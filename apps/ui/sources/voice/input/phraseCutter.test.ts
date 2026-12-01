import { describe, expect, it } from 'vitest';

import { createPhraseCutter } from './phraseCutter';

const RATE = 16_000;

function tone(ms: number, amplitude = 0.3): Float32Array {
  const out = new Float32Array((RATE * ms) / 1000);
  for (let i = 0; i < out.length; i += 1) out[i] = amplitude * Math.sin((2 * Math.PI * 300 * i) / RATE);
  return out;
}

function silence(ms: number): Float32Array {
  const out = new Float32Array((RATE * ms) / 1000);
  for (let i = 0; i < out.length; i += 1) out[i] = 0.0005 * Math.sin(i * 12.9898);
  return out;
}

function feed(parts: Float32Array[], chunk = 1365): number[] {
  const lengths: number[] = [];
  const cutter = createPhraseCutter({ onPhrase: (samples) => lengths.push(samples.length) });
  const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    all.set(part, offset);
    offset += part.length;
  }
  for (let i = 0; i < all.length; i += chunk) cutter.push(all.subarray(i, i + chunk));
  cutter.finish();
  return lengths;
}

describe('createPhraseCutter', () => {
  it('cuts at pauses after enough speech and emits the trailing phrase on finish', () => {
    const lengths = feed([silence(300), tone(1500), silence(500), tone(1500), silence(500), tone(800)]);
    expect(lengths).toHaveLength(3);
  });

  it('keeps a short utterance together with the speech after the pause', () => {
    const lengths = feed([silence(300), tone(700), silence(400), tone(1500), silence(500)]);
    expect(lengths).toHaveLength(1);
  });

  it('drops a segment without enough voiced audio', () => {
    expect(feed([silence(300), tone(300), silence(600)])).toEqual([]);
  });

  it('detects quiet but clean speech', () => {
    const hush = (ms: number) => {
      const out = new Float32Array((RATE * ms) / 1000);
      for (let i = 0; i < out.length; i += 1) out[i] = 0.00005 * Math.sin(i * 12.9898);
      return out;
    };
    expect(feed([hush(300), tone(1500, 0.002), hush(500), tone(1500, 0.002), hush(500)])).toHaveLength(2);
  });
});

