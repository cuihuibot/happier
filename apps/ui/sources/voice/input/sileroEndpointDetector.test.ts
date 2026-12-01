import { describe, expect, it, vi } from 'vitest';

import { createSileroEndpointDetector, type VadModel } from './sileroEndpointDetector';

const RATE = 48_000;

/** Steady background noise loud enough to keep the energy detector "in speech" forever. */
function noise(ms: number): Float32Array {
  const out = new Float32Array(Math.round((RATE * ms) / 1000));
  for (let i = 0; i < out.length; i += 1) out[i] = 0.05 * Math.sin(i * 1.7) * Math.sin(i * 0.013);
  return out;
}

/** Marker samples the fake model reports as speech. */
function speech(ms: number): Float32Array {
  return new Float32Array(Math.round((RATE * ms) / 1000)).fill(0.5);
}

function fakeModel(): VadModel & { chunkLengths: Set<number> } {
  const chunkLengths = new Set<number>();
  return {
    chunkLengths,
    async process(chunk) {
      chunkLengths.add(chunk.length);
      return chunk.every((v) => Math.abs(v - 0.5) < 1e-3) ? 0.95 : 0.05;
    },
  };
}

function feed(detector: { push: (s: Float32Array, r: number) => void }, ...parts: Float32Array[]) {
  for (const part of parts) {
    for (let i = 0; i < part.length; i += 4_096) detector.push(part.subarray(i, i + 4_096), RATE);
  }
}

describe('createSileroEndpointDetector', () => {
  const policy = { silenceMs: 800, minSpeechMs: 1_000 };

  it('ends the turn after speech followed by silenceMs of non-speech, even under loud steady noise', async () => {
    const onEndpoint = vi.fn();
    const model = fakeModel();
    const detector = createSileroEndpointDetector({ policy, onEndpoint, loadModel: async () => model });
    feed(detector, noise(1_000), speech(600), noise(500));
    await detector.idle();
    expect(onEndpoint).not.toHaveBeenCalled();
    feed(detector, noise(500));
    await detector.idle();
    expect(onEndpoint).toHaveBeenCalledTimes(1);
    expect([...model.chunkLengths]).toEqual([512]);
  });

  it('measures the turn limit from when speech starts, not from when the mic opened', async () => {
    const onEndpoint = vi.fn();
    const detector = createSileroEndpointDetector({ policy, onEndpoint, loadModel: async () => fakeModel() });
    feed(detector, noise(40_000), speech(2_000));
    await detector.idle();
    expect(onEndpoint).not.toHaveBeenCalled();
    feed(detector, speech(29_000));
    await detector.idle();
    expect(onEndpoint).toHaveBeenCalledTimes(1);
  });

  it('never ends a turn that has only noise', async () => {
    const onEndpoint = vi.fn();
    const detector = createSileroEndpointDetector({ policy, onEndpoint, loadModel: async () => fakeModel() });
    feed(detector, noise(5_000));
    await detector.idle();
    expect(onEndpoint).not.toHaveBeenCalled();
  });

  it('ignores an in-flight classification after the recording stops', async () => {
    const onEndpoint = vi.fn();
    let finishClassification!: (probability: number) => void;
    let blockClassification = false;
    let probability = 0.95;
    const process = vi.fn(async () => {
      if (blockClassification) {
        return new Promise<number>((resolve) => { finishClassification = resolve; });
      }
      return probability;
    });
    const detector = createSileroEndpointDetector({
      policy: { silenceMs: 96, minSpeechMs: 32 },
      onEndpoint,
      loadModel: async () => ({ process }),
    });
    detector.push(new Float32Array(512), 16_000);
    await detector.idle();
    blockClassification = true;
    detector.push(new Float32Array(512 * 3), 16_000);
    await vi.waitFor(() => expect(finishClassification).toBeTypeOf('function'));

    detector.stop();
    blockClassification = false;
    probability = 0;
    finishClassification(0);
    await detector.idle();
    detector.push(new Float32Array(512 * 3), 16_000);
    await detector.idle();

    expect(onEndpoint).not.toHaveBeenCalled();
    expect(process).toHaveBeenCalledTimes(2);
  });

  it('ignores a failed model load after the recording stops', async () => {
    const onEndpoint = vi.fn();
    let rejectLoad!: (error: Error) => void;
    const detector = createSileroEndpointDetector({
      policy: { silenceMs: 500, minSpeechMs: 200 },
      onEndpoint,
      loadModel: () => new Promise((_resolve, reject) => { rejectLoad = reject; }),
    });
    const loud = Float32Array.from({ length: RATE / 2 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 220 * i) / RATE));
    feed(detector, new Float32Array(RATE), loud, new Float32Array(RATE));
    detector.stop();
    rejectLoad(new Error('model unavailable'));
    await detector.idle();

    expect(onEndpoint).not.toHaveBeenCalled();
  });

  it('falls back to the energy detector when the model cannot load', async () => {
    const onEndpoint = vi.fn();
    const detector = createSileroEndpointDetector({
      policy: { silenceMs: 500, minSpeechMs: 200 },
      onEndpoint,
      loadModel: async () => { throw new Error('no model'); },
    });
    const quiet = new Float32Array(RATE).fill(0.0005);
    const loud = new Float32Array(RATE / 2);
    for (let i = 0; i < loud.length; i += 1) loud[i] = 0.3 * Math.sin((2 * Math.PI * 220 * i) / RATE);
    feed(detector, quiet, loud, quiet);
    await detector.idle();
    expect(onEndpoint).toHaveBeenCalledTimes(1);
  });

  it('reports whether any speech has been heard yet', async () => {
    const detector = createSileroEndpointDetector({ policy, onEndpoint: vi.fn(), loadModel: async () => fakeModel() });
    await detector.idle();
    feed(detector, noise(2_000));
    await detector.idle();
    expect(detector.heardSpeech()).toBe(false);
    feed(detector, speech(300));
    await detector.idle();
    expect(detector.heardSpeech()).toBe(true);
  });
});

