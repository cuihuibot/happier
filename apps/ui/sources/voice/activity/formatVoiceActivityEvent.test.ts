import { describe, expect, it } from 'vitest';

import { formatVoiceActivityEvent } from './formatVoiceActivityEvent';
import type { VoiceActivityEvent } from './voiceActivityEvents';

const notice: VoiceActivityEvent = {
  id: 'e1',
  ts: 1,
  sessionId: 's1',
  adapterId: 'local_conversation',
  kind: 'user.text',
  text: 'SYSTEM NOTICE, not from the user. Tell the user the following: Voice-fix needs you.',
};

describe('formatVoiceActivityEvent', () => {
  it('shows a system notice as a short session update, not as the user', () => {
    const line = formatVoiceActivityEvent(notice, new Map([['s1', 'Voice']]));

    expect(line).toContain('Voice-fix needs you.');
    expect(line).not.toContain('SYSTEM NOTICE');
    expect(line).not.toBe(formatVoiceActivityEvent({ ...notice, text: 'Voice-fix needs you.' }, new Map([['s1', 'Voice']])));
  });

  it('shows the full notice when system notices are shown', () => {
    expect(formatVoiceActivityEvent(notice, undefined, { showSystemNotices: true })).toContain(notice.kind === 'user.text' ? notice.text : '');
  });
});
