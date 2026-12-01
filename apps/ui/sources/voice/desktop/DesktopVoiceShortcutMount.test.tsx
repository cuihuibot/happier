import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

const tauri = vi.hoisted(() => ({
  invoke: vi.fn(async (_command: string, _args?: Record<string, unknown>) => ({ enabled: true })),
  listeners: new Map<string, (payload: unknown) => void>(),
}));
const voiceState = vi.hoisted(() => ({ providerId: 'local_conversation' as string, feature: true }));
const toggleLocalVoiceTurn = vi.hoisted(() => vi.fn(async (_sessionId: string) => {}));
const manager = vi.hoisted(() => ({
  toggle: vi.fn(async (_sessionId: string) => {}),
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
  useSetting: (key: string) => (key === 'voice' ? { providerId: voiceState.providerId } : null),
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
    voiceState.feature = true;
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

  it('treats the floating bar button as a shortcut tap and remembers the key for the bar', async () => {
    tauri.invoke.mockImplementation(async () => ({ enabled: true, accelerator: 'Alt+Space' }) as any);
    const { DesktopVoiceShortcutMount } = await import('./DesktopVoiceShortcutMount');
    const screen = await renderScreen(<DesktopVoiceShortcutMount />);
    await flush();

    await act(async () => { tauri.listeners.get('desktop_voice_toggle_requested')?.(null); });
    await flush();
    expect(toggleLocalVoiceTurn).toHaveBeenCalledWith('voice-1');
    expect(setAccelerator).toHaveBeenCalledWith('Alt+Space');

    await screen.unmount();
    expect(tauri.listeners.has('desktop_voice_toggle_requested')).toBe(false);
    expect(setAccelerator).toHaveBeenLastCalledWith(null);
  });

  it('leaves the shortcut free for other apps while voice is off', async () => {
    voiceState.providerId = 'off';
    const { DesktopVoiceShortcutMount } = await import('./DesktopVoiceShortcutMount');
    const screen = await renderScreen(<DesktopVoiceShortcutMount />);
    await flush();

    expect(tauri.invoke).not.toHaveBeenCalledWith('desktop_set_voice_shortcut_enabled', { enabled: true });
    await screen.unmount();
  });
});
