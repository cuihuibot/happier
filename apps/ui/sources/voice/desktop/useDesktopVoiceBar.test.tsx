/**
 * @vitest-environment jsdom
 */
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

const state = vi.hoisted(() => ({
  providerId: 'local_conversation' as string,
  feature: true,
  snapshot: { adapterId: 'local_conversation', sessionId: 'voice-1', status: 'connected', mode: 'thinking', canStop: true } as Record<string, unknown>,
}));

vi.mock('@/hooks/server/useFeatureEnabled', () => ({ useFeatureEnabled: () => state.feature }));
vi.mock('@/sync/domains/state/storage', () => ({
  useSetting: (key: string) => (key === 'voice' ? { providerId: state.providerId } : null),
}));
vi.mock('@/voice/session/voiceSession', () => ({ useVoiceSessionSnapshot: () => state.snapshot }));
const nativeWindow = vi.hoisted(() => ({
  tauri: false,
  focused: true,
  focusListener: null as ((event: { payload: boolean }) => void) | null,
}));
vi.mock('@/utils/platform/tauri', () => ({ isTauriDesktop: () => nativeWindow.tauri }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    isFocused: async () => nativeWindow.focused,
    onFocusChanged: async (handler: (event: { payload: boolean }) => void) => {
      nativeWindow.focusListener = handler;
      return () => { nativeWindow.focusListener = null; };
    },
  }),
}));

type Bar = Readonly<{ visible: boolean; model: Record<string, unknown> | null }>;

async function renderBar(): Promise<{ current: Bar | null }> {
  const { useDesktopVoiceBar } = await import('./useDesktopVoiceBar');
  const seen: { current: Bar | null } = { current: null };
  function Probe() {
    seen.current = useDesktopVoiceBar();
    return null;
  }
  await renderScreen(<Probe />);
  return seen;
}

describe('useDesktopVoiceBar', () => {
  afterEach(async () => {
    state.providerId = 'local_conversation';
    state.feature = true;
    nativeWindow.tauri = false;
    nativeWindow.focused = true;
    nativeWindow.focusListener = null;
    const { useVoiceActivityStore } = await import('@/voice/activity/voiceActivityStore');
    useVoiceActivityStore.getState().clearSession('voice-1');
    const { setDesktopVoiceShortcutAccelerator } = await import('./useDesktopVoiceBar');
    setDesktopVoiceShortcutAccelerator(null);
    vi.restoreAllMocks();
  });

  it('shows what you asked and the shortcut while Happier is in the background', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    const { useVoiceActivityStore } = await import('@/voice/activity/voiceActivityStore');
    useVoiceActivityStore.getState().append({ id: 'e1', ts: 1, sessionId: 'voice-1', adapterId: 'local_conversation', kind: 'user.text', text: 'Check the build' } as any);
    const { setDesktopVoiceShortcutAccelerator } = await import('./useDesktopVoiceBar');
    setDesktopVoiceShortcutAccelerator('Ctrl+Alt+Space');

    const bar = await renderBar();

    expect(bar.current?.visible).toBe(true);
    expect(bar.current?.model).toMatchObject({ status: 'thinking', line: 'Check the build' });
    expect(bar.current?.model?.shortcutLabel).toEqual(expect.any(String));
  });

  it('hides while Happier is in front and reappears when it loses focus', async () => {
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const bar = await renderBar();
    expect(bar.current?.visible).toBe(false);

    hasFocus.mockReturnValue(false);
    await act(async () => { window.dispatchEvent(new Event('blur')); });
    expect(bar.current?.visible).toBe(true);
  });

  it('trusts the desktop window focus when the webview still reports focus', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    nativeWindow.tauri = true;
    nativeWindow.focused = false;

    const bar = await renderBar();
    await act(async () => { await Promise.resolve(); });
    expect(bar.current?.visible).toBe(true);

    await act(async () => { nativeWindow.focusListener?.({ payload: true }); });
    expect(bar.current?.visible).toBe(false);
  });

  it('stays hidden while voice is off', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    state.providerId = 'off';
    const bar = await renderBar();
    expect(bar.current?.visible).toBe(false);
  });
});
