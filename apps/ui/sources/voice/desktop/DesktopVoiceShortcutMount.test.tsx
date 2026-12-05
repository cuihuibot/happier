import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

const tauri = vi.hoisted(() => ({
  invoke: vi.fn(async (_command: string, _args?: Record<string, unknown>) => ({ enabled: true })),
  listeners: new Map<string, (payload: unknown) => void>(),
}));
const voiceState = vi.hoisted(() => ({
  providerId: 'local_conversation' as string,
  conversationMode: 'agent' as string,
  feature: true,
  startOnLaunch: false,
  settingsVersion: 7 as number | null,
  isDataReady: true,
}));
const toggleLocalVoiceTurn = vi.hoisted(() => vi.fn(async (_sessionId: string) => {}));
const manager = vi.hoisted(() => ({
  toggle: vi.fn(async (_sessionId: string) => {}),
  startMuted: vi.fn(async (_sessionId: string) => {}),
  getSnapshot: vi.fn(() => ({ adapterId: 'local_conversation', sessionId: 'voice-1', status: 'connected', mode: 'idle', canStop: true })),
}));

vi.mock('@/utils/platform/tauri', () => ({
  isTauriDesktop: () => true,
  invokeTauri: (command: string, args?: Record<string, unknown>) => tauri.invoke(command, args),
  listenTauriEvent: async (event: string, handler: (payload: unknown) => void) => {
    tauri.listeners.set(event, handler);
    return () => tauri.listeners.delete(event);
  },
}));
vi.mock('@/components/pets/desktop/runtime/isDesktopPetOverlayWindowContext', () => ({
  isDesktopPetOverlayWindowContext: () => false,
}));
vi.mock('@/hooks/server/useFeatureEnabled', () => ({ useFeatureEnabled: () => voiceState.feature }));
vi.mock('@/sync/domains/state/storage', () => ({
  storage: (selector: (state: { settingsVersion: number | null; isDataReady: boolean }) => unknown) =>
    selector({ settingsVersion: voiceState.settingsVersion, isDataReady: voiceState.isDataReady }),
  useSetting: (key: string) => (key === 'voice'
    ? { providerId: voiceState.providerId, adapters: { local_conversation: { conversationMode: voiceState.conversationMode } } }
    : null),
  useLocalSetting: (key: string) => (key === 'desktopVoiceStartOnLaunch' ? voiceState.startOnLaunch : null),
}));
vi.mock('@/voice/local/localVoiceEngine', () => ({ toggleLocalVoiceTurn }));
const setAccelerator = vi.hoisted(() => vi.fn());
vi.mock('./useDesktopVoiceBar', () => ({ setDesktopVoiceShortcutAccelerator: setAccelerator }));
vi.mock('@/voice/session/voiceSession', () => ({ voiceSessionManager: manager }));
vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({ Platform: { OS: 'web', select: (v: Record<string, unknown>) => v.web ?? v.default } });
});

async function flush() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

describe('DesktopVoiceShortcutMount', () => {
  afterEach(() => {
    tauri.invoke.mockClear();
    tauri.listeners.clear();
    toggleLocalVoiceTurn.mockClear();
    voiceState.providerId = 'local_conversation';
    voiceState.conversationMode = 'agent';
    voiceState.feature = true;
    voiceState.startOnLaunch = false;
    voiceState.settingsVersion = 7;
    voiceState.isDataReady = true;
    manager.startMuted.mockClear();
    manager.getSnapshot.mockImplementation(() => ({ adapterId: 'local_conversation', sessionId: 'voice-1', status: 'connected', mode: 'idle', canStop: true }));
    vi.resetModules();
  });

  it('registers the system shortcut while voice is on and turns a key press into a voice turn', async () => {
    const { DesktopVoiceShortcutMount } = await import('./DesktopVoiceShortcutMount');
    const screen = await renderScreen(<DesktopVoiceShortcutMount />);
    await flush();

    expect(tauri.invoke).toHaveBeenCalledWith('desktop_set_voice_shortcut_enabled', { enabled: true });
    await act(async () => { tauri.listeners.get('desktop_voice_shortcut')?.({ state: 'pressed' }); });
    await flush();
    expect(toggleLocalVoiceTurn).toHaveBeenCalledWith('voice-1');

    await screen.unmount();
    expect(tauri.invoke).toHaveBeenLastCalledWith('desktop_set_voice_shortcut_enabled', { enabled: false });
    expect(tauri.listeners.has('desktop_voice_shortcut')).toBe(false);
  });

  it('remembers the registered key so the floating bar can show it', async () => {
    tauri.invoke.mockImplementation(async () => ({ enabled: true, accelerator: 'Alt+Space' }) as any);
    const { DesktopVoiceShortcutMount } = await import('./DesktopVoiceShortcutMount');
    const screen = await renderScreen(<DesktopVoiceShortcutMount />);
    await flush();
    expect(setAccelerator).toHaveBeenCalledWith('Alt+Space');

    await screen.unmount();
    expect(setAccelerator).toHaveBeenLastCalledWith(null);
    tauri.invoke.mockImplementation(async () => ({ enabled: true }));
  });

  it('leaves the shortcut free for other apps while voice is off', async () => {
    voiceState.providerId = 'off';
    const { DesktopVoiceShortcutMount } = await import('./DesktopVoiceShortcutMount');
    const screen = await renderScreen(<DesktopVoiceShortcutMount />);
    await flush();

    expect(tauri.invoke).not.toHaveBeenCalledWith('desktop_set_voice_shortcut_enabled', { enabled: true });
    await screen.unmount();
  });

  it('starts the voice assistant with the mic off once per launch, after account settings load', async () => {
    voiceState.startOnLaunch = true;
    voiceState.settingsVersion = null;
    let connected = false;
    manager.getSnapshot.mockImplementation(() => ({ status: connected ? 'connected' : 'disconnected' }) as any);
    manager.startMuted.mockImplementation(async () => { connected = true; });
    const { DesktopVoiceShortcutMount } = await import('./DesktopVoiceShortcutMount');
    const first = await renderScreen(<DesktopVoiceShortcutMount />);
    await flush();
    expect(manager.startMuted).not.toHaveBeenCalled();
    await first.unmount();

    voiceState.settingsVersion = 7;
    const second = await renderScreen(<DesktopVoiceShortcutMount />);
    await flush();
    expect(manager.startMuted).toHaveBeenCalledTimes(1);
    expect(manager.startMuted).toHaveBeenCalledWith('');
    await second.unmount();

    const third = await renderScreen(<DesktopVoiceShortcutMount />);
    await flush();
    expect(manager.startMuted).toHaveBeenCalledTimes(1);
    expect(toggleLocalVoiceTurn).not.toHaveBeenCalled();
    await third.unmount();
  });

  it('does not start voice at launch when the setting is off', async () => {
    const { DesktopVoiceShortcutMount } = await import('./DesktopVoiceShortcutMount');
    const screen = await renderScreen(<DesktopVoiceShortcutMount />);
    await flush();
    expect(manager.startMuted).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('retries the launch start until voice connects', async () => {
    vi.useFakeTimers();
    try {
      voiceState.startOnLaunch = true;
      let connected = false;
      manager.getSnapshot.mockImplementation(() => ({
        adapterId: connected ? 'local_conversation' : null,
        sessionId: connected ? 'voice-1' : null,
        status: connected ? 'connected' : 'disconnected',
        mode: 'idle',
        canStop: connected,
      }) as any);
      manager.startMuted.mockImplementationOnce(async () => { throw new Error('sessions not synced yet'); });
      manager.startMuted.mockImplementationOnce(async () => { connected = true; });
      const { DesktopVoiceShortcutMount } = await import('./DesktopVoiceShortcutMount');
      const screen = await renderScreen(<DesktopVoiceShortcutMount />);
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });

      expect(manager.startMuted).toHaveBeenCalledTimes(2);
      await screen.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});
