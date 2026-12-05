import { describe, expect, it } from 'vitest';

import { shouldStartDesktopVoiceOnLaunch } from './desktopVoiceStart';

const agentVoice = { providerId: 'local_conversation', adapters: { local_conversation: { conversationMode: 'agent' } } };
const ready = { voiceFeatureEnabled: true, accountSettingsLoaded: true, sessionsReady: true, startOnLaunch: true, voice: agentVoice };

describe('shouldStartDesktopVoiceOnLaunch', () => {
  it('starts the local voice assistant once account settings are loaded', () => {
    expect(shouldStartDesktopVoiceOnLaunch(ready)).toBe(true);
  });

  it('waits for account settings and synced sessions, and respects the setting and the voice feature', () => {
    expect(shouldStartDesktopVoiceOnLaunch({ ...ready, accountSettingsLoaded: false })).toBe(false);
    expect(shouldStartDesktopVoiceOnLaunch({ ...ready, sessionsReady: false })).toBe(false);
    expect(shouldStartDesktopVoiceOnLaunch({ ...ready, startOnLaunch: false })).toBe(false);
    expect(shouldStartDesktopVoiceOnLaunch({ ...ready, voiceFeatureEnabled: false })).toBe(false);
  });

  it('only starts the local voice assistant, not per-session or paid realtime voice', () => {
    expect(shouldStartDesktopVoiceOnLaunch({ ...ready, voice: { providerId: 'off' } })).toBe(false);
    expect(shouldStartDesktopVoiceOnLaunch({ ...ready, voice: { providerId: 'realtime_elevenlabs' } })).toBe(false);
    expect(shouldStartDesktopVoiceOnLaunch({
      ...ready,
      voice: { providerId: 'local_conversation', adapters: { local_conversation: { conversationMode: 'direct_session' } } },
    })).toBe(false);
  });
});
