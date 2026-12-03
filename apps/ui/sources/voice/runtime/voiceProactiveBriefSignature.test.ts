import { describe, expect, it } from 'vitest';

import { resolveVoiceProactiveBriefSignature } from './voiceProactiveBriefSignature';

const base = {
  state: 'needs_you' as const,
  pendingPermission: null,
  lastError: null,
  lastResult: 'Ready for another test.',
  options: [{ label: 'Choice A' }, { label: 'Choice B' }],
  latestMessage: { createdAt: 1_000 },
};

describe('resolveVoiceProactiveBriefSignature', () => {
  it('changes for a new reply even when its text is the same', () => {
    expect(resolveVoiceProactiveBriefSignature({ ...base, latestMessage: { createdAt: 2_000 } }))
      .not.toBe(resolveVoiceProactiveBriefSignature(base));
  });

  it('changes when only the options differ', () => {
    expect(resolveVoiceProactiveBriefSignature({ ...base, options: [{ label: 'Option X' }, { label: 'Option Y' }] }))
      .not.toBe(resolveVoiceProactiveBriefSignature(base));
  });

  it('stays the same for the same reply', () => {
    expect(resolveVoiceProactiveBriefSignature({ ...base })).toBe(resolveVoiceProactiveBriefSignature(base));
  });
});
