import { describe, expect, it, vi } from 'vitest';

import { createEnergyEndpointDetector } from './energyEndpointDetector';

const RATE = 16_000;

function tone(ms: number, amplitude: number): Float32Array {
  const out = new Float32Array(Math.round((RATE * ms) / 1000));
  for (let i = 0; i < out.length; i += 1) out[i] = amplitude * Math.sin((2 * Math.PI * 220 * i) / RATE);
  return out;
}

function feed(detector: ReturnType<typeof createEnergyEndpointDetector>, ...parts: Float32Array[]) {
  // Uneven chunk sizes exercise frame carry-over between pushes.
  for (const part of parts) {
    for (let i = 0; i < part.length; i += 1_337) detector.push(part.subarray(i, i + 1_337), RATE);
  }
}

describe('createEnergyEndpointDetector', () => {
  const policy = { silenceMs: 800, minSpeechMs: 300 };

  it('fires once after speech followed by the configured silence', () => {
    const onEndpoint = vi.fn();
    const detector = createEnergyEndpointDetector({ policy, onEndpoint });
    feed(detector, tone(300, 0.001), tone(600, 0.2), tone(500, 0.001));
    expect(onEndpoint).not.toHaveBeenCalled();
    // Resumed speech resets the silence wait.
    feed(detector, tone(300, 0.2), tone(600, 0.001));
    expect(onEndpoint).not.toHaveBeenCalled();
    feed(detector, tone(400, 0.001), tone(1_000, 0.001));
    expect(onEndpoint).toHaveBeenCalledTimes(1);
  });

  it('does not cut off speech that starts after a long silent wait', () => {
    const onEndpoint = vi.fn();
    const detector = createEnergyEndpointDetector({ policy, onEndpoint });
    feed(detector, tone(40_000, 0.001), tone(2_000, 0.2));
    expect(onEndpoint).not.toHaveBeenCalled();
    feed(detector, tone(1_000, 0.001));
    expect(onEndpoint).toHaveBeenCalledTimes(1);
  });

  it('does not fire on silence or on speech shorter than minSpeechMs', () => {
    const onEndpoint = vi.fn();
    feed(createEnergyEndpointDetector({ policy, onEndpoint }), tone(3_000, 0.001));
    feed(createEnergyEndpointDetector({ policy, onEndpoint }), tone(300, 0.001), tone(100, 0.2), tone(2_000, 0.001));
    expect(onEndpoint).not.toHaveBeenCalled();
  });

  it('treats steady background noise as silence once the noise floor adapts', () => {
    const onEndpoint = vi.fn();
    const detector = createEnergyEndpointDetector({ policy, onEndpoint });
    feed(detector, tone(500, 0.008), tone(600, 0.2), tone(1_000, 0.008));
    expect(onEndpoint).toHaveBeenCalledTimes(1);
  });

  it('ends the turn over loud steady noise relative to the speech peak', () => {
    const onEndpoint = vi.fn();
    const detector = createEnergyEndpointDetector({ policy, onEndpoint });
    feed(detector, tone(500, 0.06), tone(800, 0.4), tone(1_000, 0.06));
    expect(onEndpoint).toHaveBeenCalledTimes(1);
  });

  it('ends a turn that never falls quiet after the maximum turn length', () => {
    const onEndpoint = vi.fn();
    const detector = createEnergyEndpointDetector({ policy, onEndpoint });
    feed(detector, tone(29_000, 0.3));
    expect(onEndpoint).not.toHaveBeenCalled();
    feed(detector, tone(1_500, 0.3));
    expect(onEndpoint).toHaveBeenCalledTimes(1);
  });
});
