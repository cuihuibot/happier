import { describe, expect, it } from 'vitest';

import { voiceSettingsDefaults } from '@/sync/domains/settings/voiceSettings';

import { shouldTurnOffHostedVoice } from './hostedVoiceGate';

const hosted = voiceSettingsDefaults;
const localAgent = { ...voiceSettingsDefaults, providerId: 'local_conversation' as const };

describe('shouldTurnOffHostedVoice', () => {
  it('waits for the account settings before judging a fresh profile', () => {
    // A fresh profile holds factory defaults (hosted voice) until the account settings arrive.
    expect(shouldTurnOffHostedVoice({ isAuthenticated: true, happierVoiceSupported: false, settingsVersion: null, voice: hosted })).toBe(false);
  });

  it('turns hosted voice off once the loaded account settings use it on a server without it', () => {
    expect(shouldTurnOffHostedVoice({ isAuthenticated: true, happierVoiceSupported: false, settingsVersion: 7, voice: hosted })).toBe(true);
  });

  it('leaves other voice setups and supporting servers alone', () => {
    expect(shouldTurnOffHostedVoice({ isAuthenticated: true, happierVoiceSupported: false, settingsVersion: 7, voice: localAgent })).toBe(false);
    expect(shouldTurnOffHostedVoice({ isAuthenticated: true, happierVoiceSupported: true, settingsVersion: 7, voice: hosted })).toBe(false);
    expect(shouldTurnOffHostedVoice({ isAuthenticated: true, happierVoiceSupported: null, settingsVersion: 7, voice: hosted })).toBe(false);
    expect(shouldTurnOffHostedVoice({ isAuthenticated: false, happierVoiceSupported: false, settingsVersion: 7, voice: hosted })).toBe(false);
  });
});
