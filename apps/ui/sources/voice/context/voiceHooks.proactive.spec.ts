import { beforeEach, describe, expect, it, vi } from 'vitest';

import { storage } from '@/sync/domains/state/storage';
import { settingsDefaults } from '@/sync/domains/settings/settings';

const { notifyVoiceProactiveSessionChanged, resetVoiceProactiveUpdates } = vi.hoisted(() => ({
  notifyVoiceProactiveSessionChanged: vi.fn<(sessionId: string) => void>(),
  resetVoiceProactiveUpdates: vi.fn<() => void>(),
}));

vi.mock('@/voice/runtime/voiceProactiveUpdatesRuntime', () => ({
  notifyVoiceProactiveSessionChanged: (sessionId: string) => notifyVoiceProactiveSessionChanged(sessionId),
  resetVoiceProactiveUpdates: () => resetVoiceProactiveUpdates(),
}));

import { voiceHooks } from './voiceHooks';

describe('voiceHooks proactive updates', () => {
  beforeEach(() => {
    notifyVoiceProactiveSessionChanged.mockReset();
    resetVoiceProactiveUpdates.mockReset();
    storage.setState((state: any) => ({ ...state, settings: { ...settingsDefaults } }));
  });

  it('reports a new permission request as a possible needs-you change', () => {
    voiceHooks.onAgentRequest('s1', 'r1', 'permission', 'Bash', { command: 'yarn db:migrate' });
    expect(notifyVoiceProactiveSessionChanged).toHaveBeenCalledWith('s1');
  });

  it('does not report permission requests when sharing permission requests is disabled', () => {
    storage.setState((state: any) => ({
      ...state,
      settings: {
        ...settingsDefaults,
        voice: { ...settingsDefaults.voice, privacy: { ...settingsDefaults.voice.privacy, sharePermissionRequests: false } },
      },
    }));
    voiceHooks.onAgentRequest('s1', 'r1', 'permission', 'Bash', {});
    expect(notifyVoiceProactiveSessionChanged).not.toHaveBeenCalled();
  });

  it('reports a ready event as a possible finished or error change', () => {
    voiceHooks.onReady('s1', []);
    expect(notifyVoiceProactiveSessionChanged).toHaveBeenCalledWith('s1');
  });

  it('resets the proactive announcer when voice starts or stops', () => {
    voiceHooks.onVoiceStopped();
    voiceHooks.onVoiceStarted('');
    expect(resetVoiceProactiveUpdates).toHaveBeenCalledTimes(2);
  });
});
