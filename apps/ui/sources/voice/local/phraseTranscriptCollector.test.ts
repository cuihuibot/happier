import { describe, expect, it, vi } from 'vitest';

import { createPhraseTranscriptCollector } from './phraseTranscriptCollector';

describe('createPhraseTranscriptCollector', () => {
  it('transcribes phrases one at a time and returns them in order, skipping failures and blanks', async () => {
    let active = 0;
    let maxActive = 0;
    const transcribe = vi.fn(async (samples: Float32Array) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      if (samples[0] === 2) throw new Error('stt_failed');
      return samples[0] === 3 ? '  ' : ` phrase ${samples[0]} `;
    });
    const collector = createPhraseTranscriptCollector(transcribe);

    for (const id of [1, 2, 3, 4]) collector.add(new Float32Array([id]));

    await expect(collector.results()).resolves.toEqual(['phrase 1', 'phrase 4']);
    expect(maxActive).toBe(1);
  });
});
