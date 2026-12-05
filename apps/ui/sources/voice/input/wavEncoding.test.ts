import { describe, expect, it } from 'vitest';

import { encodeMonoPcm16Wav, highPassRumble, normalizePeak, resampleLinear } from './wavEncoding';

function readAscii(view: DataView, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) out += String.fromCharCode(view.getUint8(offset + i));
  return out;
}

describe('encodeMonoPcm16Wav', () => {
  it('writes a canonical 16-bit mono PCM header and clamped samples', () => {
    const buffer = encodeMonoPcm16Wav(new Float32Array([0, 1, -1, 2, -2, 0.5]), 16_000);
    const view = new DataView(buffer);

    expect(buffer.byteLength).toBe(44 + 6 * 2);
    expect(readAscii(view, 0, 4)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(36 + 12);
    expect(readAscii(view, 8, 4)).toBe('WAVE');
    expect(readAscii(view, 12, 4)).toBe('fmt ');
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint32(28, true)).toBe(32_000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(readAscii(view, 36, 4)).toBe('data');
    expect(view.getUint32(40, true)).toBe(12);

    const samples = Array.from({ length: 6 }, (_, i) => view.getInt16(44 + i * 2, true));
    expect(samples).toEqual([0, 32767, -32768, 32767, -32768, 16384]);
  });
});

describe('resampleLinear', () => {
  it('keeps duration when downsampling 48 kHz to 16 kHz', () => {
    const input = new Float32Array(48_000).map((_, i) => (i % 3) / 3);
    const output = resampleLinear(input, 48_000, 16_000);
    expect(output.length).toBe(16_000);
    expect(output[1]).toBeCloseTo(input[3], 5);
  });

  it('returns the input unchanged when rates match', () => {
    const input = new Float32Array([0.1, 0.2]);
    expect(resampleLinear(input, 16_000, 16_000)).toBe(input);
  });
});

describe('normalizePeak', () => {
  it('boosts quiet speech to the target peak', () => {
    const out = normalizePeak(new Float32Array([0.01, -0.02, 0.015]), { targetPeak: 0.8, maxGain: 100 });
    expect(Math.max(...Array.from(out, Math.abs))).toBeCloseTo(0.8, 5);
    expect(out[0]).toBeCloseTo(0.4, 5);
  });

  it('caps the gain so near-silence is not blown up into noise', () => {
    const out = normalizePeak(new Float32Array([0.001, -0.001]), { targetPeak: 0.8, maxGain: 10 });
    expect(out[0]).toBeCloseTo(0.01, 6);
  });

  it('never attenuates audio that is already loud enough', () => {
    const input = new Float32Array([0.95, -0.5]);
    expect(normalizePeak(input, { targetPeak: 0.8, maxGain: 10 })).toBe(input);
  });
});

describe('highPassRumble', () => {
  const sr = 16_000;
  const tone = (hz: number, amp: number) => Float32Array.from({ length: sr }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / sr));
  const rms = (x: Float32Array, from = sr / 2) => Math.sqrt(x.slice(from).reduce((s, v) => s + v * v, 0) / (x.length - from));

  it('removes low rumble below speech', () => {
    expect(rms(highPassRumble(tone(45, 0.5), sr))).toBeLessThan(rms(tone(45, 0.5)) * 0.05);
  });

  it('keeps the speech band', () => {
    const out = highPassRumble(tone(300, 0.5), sr);
    expect(rms(out)).toBeGreaterThan(rms(tone(300, 0.5)) * 0.95);
  });
});
