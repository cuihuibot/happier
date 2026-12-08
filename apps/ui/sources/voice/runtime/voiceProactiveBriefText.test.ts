import { describe, expect, it } from 'vitest';

import { composeVoiceProactiveBriefText } from './voiceProactiveBriefText';

const base = {
  title: 'Voice-fix',
  spoken: 'Voice-fix is waiting on you to choose between three options.',
  lastResult: 'The floating bar now stays where you put it when switching apps.',
  options: [] as Array<{ label: string; description: string | null }>,
};

describe('composeVoiceProactiveBriefText', () => {
  it('names every option and the context so the agent can recommend one without tools', () => {
    const text = composeVoiceProactiveBriefText({
      ...base,
      options: [
        { label: 'Tested — stays put now', description: null },
        { label: 'It still moves — I will describe when', description: 'Needs more debugging' },
        { label: 'It reset to the corner after restarting Happier', description: null },
      ],
    });

    expect(text).toContain('Voice-fix is waiting on you to choose between three options.');
    expect(text).toContain('The floating bar now stays where you put it when switching apps.');
    expect(text).toContain('"Tested — stays put now"');
    expect(text).toContain('"It still moves — I will describe when" (Needs more debugging)');
    expect(text).toContain('"It reset to the corner after restarting Happier"');
    expect(text).toMatch(/recommend/i);
  });

  it('keeps plain updates unchanged', () => {
    expect(composeVoiceProactiveBriefText({ ...base, spoken: 'Docs finished: build passes.' })).toBe('Docs finished: build passes.');
  });

  it('keeps long option lists and context bounded', () => {
    const text = composeVoiceProactiveBriefText({
      ...base,
      lastResult: 'x'.repeat(2000),
      options: Array.from({ length: 12 }, (_, index) => ({ label: `Option ${index} ${'y'.repeat(400)}`, description: null })),
    });

    expect(text.length).toBeLessThan(2000);
    expect(text).toContain('Option 0');
    expect(text).not.toContain('Option 11');
  });

  it('asks for every option to be said by its label, and never asks the user what they mean', () => {
    const text = composeVoiceProactiveBriefText({
      ...base,
      options: [{ label: 'Option Green', description: null }, { label: 'Option Gray', description: null }],
    });

    expect(text).toContain('Say every option by its label');
    expect(text).toContain('only if what the session said makes one clearly better');
    expect(text).toContain('Do not ask the user what the options mean');
    expect(text).not.toContain('Recommend the one you think is best');
  });
});
