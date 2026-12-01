import { describe, expect, it } from 'vitest';

import { createBargeInHandoffBuffer } from './bargeInHandoffBuffer';

const filled = (length: number, value: number) => new Float32Array(length).fill(value);

describe('createBargeInHandoffBuffer', () => {
  it('keeps only the most recent pre-roll while waiting for a barge-in', () => {
    const buffer = createBargeInHandoffBuffer({ preRollSamples: 4, maxSamples: 10 });
    buffer.push(filled(3, 1));
    buffer.push(filled(3, 2));
    expect(Array.from(buffer.take())).toEqual([1, 2, 2, 2]);
  });

  it('keeps everything after the barge-in, oldest first, up to the cap', () => {
    const buffer = createBargeInHandoffBuffer({ preRollSamples: 2, maxSamples: 6 });
    buffer.push(filled(3, 1));
    buffer.keepFromHere();
    buffer.push(filled(2, 2));
    buffer.push(filled(3, 3));
    expect(Array.from(buffer.take())).toEqual([1, 1, 2, 2, 3, 3]);
  });
});
