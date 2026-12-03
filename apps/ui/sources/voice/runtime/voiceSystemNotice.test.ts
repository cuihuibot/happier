import { describe, expect, it } from 'vitest';

import { buildVoiceSystemNotice, readVoiceSystemNoticeBody } from './voiceSystemNotice';

describe('voice system notices', () => {
  it('reads back the update a notice carries', () => {
    const notice = buildVoiceSystemNotice('Voice-fix needs you. Options: Deploy, Wait.');

    expect(notice.startsWith('SYSTEM NOTICE, not from the user.')).toBe(true);
    expect(readVoiceSystemNoticeBody(notice)).toBe('Voice-fix needs you. Options: Deploy, Wait.');
    expect(readVoiceSystemNoticeBody(`  ${notice}\n`)).toBe('Voice-fix needs you. Options: Deploy, Wait.');
  });

  it('reads notices sent with older instructions', () => {
    expect(readVoiceSystemNoticeBody('SYSTEM NOTICE, not from the user. Say this: Build finished.')).toBe('Build finished.');
  });

  it('ignores what the user said', () => {
    expect(readVoiceSystemNoticeBody('Check the voice-fix session')).toBeNull();
    expect(readVoiceSystemNoticeBody('What does SYSTEM NOTICE, not from the user. mean?')).toBeNull();
  });
});
