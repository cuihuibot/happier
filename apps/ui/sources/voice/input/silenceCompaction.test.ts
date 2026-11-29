import { describe, expect, it } from 'vitest';

import { compactSilence } from './silenceCompaction';

const RATE = 16_000;

function speech(ms: number): number[] {
  const n = Math.round((RATE * ms) / 1000);
  return Array.from({ length: n }, (_, i) => 0.2 * Math.sin((2 * Math.PI * 220 * i) / RATE));
}

function quiet(ms: number): number[] {
  const n = Math.round((RATE * ms) / 1000);
  // Low-level room noise, well below speech.
  return Array.from({ length: n }, (_, i) => 0.0008 * Math.sin(i * 1.7));
}

const seconds = (samples: Float32Array) => samples.length / RATE;

describe('compactSilence', () => {
  it('returns no audio when the recording holds no speech', () => {
    expect(compactSilence(new Float32Array(quiet(3_000)), RATE).length).toBe(0);
    expect(compactSilence(new Float32Array([...quiet(2_000), ...speech(40), ...quiet(2_000)]), RATE).length).toBe(0);
  });

  it('trims leading and trailing silence down to the edge padding', () => {
    const out = compactSilence(new Float32Array([...quiet(2_000), ...speech(1_000), ...quiet(3_000)]), RATE);
    expect(seconds(out)).toBeCloseTo(0.3 + 1 + 0.3, 2);
  });

  it('shortens long interior pauses but keeps natural ones', () => {
    const longPause = compactSilence(new Float32Array([...speech(1_000), ...quiet(4_000), ...speech(1_000)]), RATE);
    expect(seconds(longPause)).toBeCloseTo(1 + 0.5 + 1, 2);

    const shortPause = compactSilence(new Float32Array([...speech(1_000), ...quiet(1_000), ...speech(1_000)]), RATE);
    expect(seconds(shortPause)).toBeCloseTo(3, 2);
  });

  it('returns continuous speech unchanged', () => {
    const input = new Float32Array(speech(2_000));
    expect(compactSilence(input, RATE)).toBe(input);
  });
});
