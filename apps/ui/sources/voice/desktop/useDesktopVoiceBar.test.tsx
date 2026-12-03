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
  useSetting: (key: string) => (key === 'voice'
    ? { providerId: state.providerId, adapters: { local_conversation: { conversationMode: 'agent' } } }
    : null),
  useLocalSetting: (key: string) => (key === 'desktopPetOverlayAnchor' ? 'bottomRight' : null),
}));
const attention = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock('@/voice/tools/actionImpl/sessionBrief', () => ({
  listSessionsNeedingYouForDesktop: () => attention.items,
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

type Bar = Readonly<{ visible: boolean; model: Record<string, any> | null; window: { width: number; height: number } }>;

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
    attention.items = [];
    const { useDesktopVoiceBarStore } = await import('./desktopVoiceBarStore');
    useDesktopVoiceBarStore.getState().reset();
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

  it('shows a waiting session as a card you can collapse and expand again', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    attention.items = [{
      brief: {
        sessionId: 's1',
        title: 'AutoCAD MCP research',
        latestMessage: { role: 'assistant', text: 'UBJN6NM is the last untested machine.', createdAt: 7 },
        pendingQuestion: null,
        lastResult: null,
        options: [{ label: 'Wait for the user', description: null }, { label: 'Start AutoCAD now', description: null }],
      },
      hasPendingRequest: false,
    }];

    const bar = await renderBar();
    expect(bar.current?.model?.panel).toEqual({
      kind: 'attention',
      attention: {
        key: 's1:7',
        sessionId: 's1',
        title: 'AutoCAD MCP research',
        message: 'UBJN6NM is the last untested machine.',
        options: ['Wait for the user', 'Start AutoCAD now'],
        canAnswer: true,
        collapsed: false,
      },
    });
    expect(bar.current?.window.height).toBeGreaterThan(56);

    const { useDesktopVoiceBarStore } = await import('./desktopVoiceBarStore');
    await act(async () => { useDesktopVoiceBarStore.getState().setAttentionCollapsed('s1:7', true); });
    expect(bar.current?.model?.panel).toBeNull();
    expect(bar.current?.model?.attention).toMatchObject({ key: 's1:7', collapsed: true });
    expect(bar.current?.window.height).toBe(56);

    await act(async () => { useDesktopVoiceBarStore.getState().setAttentionCollapsed('s1:7', false); });
    expect(bar.current?.model?.panel).toMatchObject({ kind: 'attention', attention: { collapsed: false } });
  });

  it('opens the chat panel and closes it when Happier comes back to the front', async () => {
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    const { useDesktopVoiceBarStore } = await import('./desktopVoiceBarStore');
    const bar = await renderBar();
    await act(async () => { useDesktopVoiceBarStore.getState().setChatOpen(true); });
    expect(bar.current?.model?.panel?.kind).toBe('chat');
    expect(bar.current?.model?.chatAvailable).toBe(true);

    hasFocus.mockReturnValue(true);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(bar.current?.visible).toBe(false);
    expect(useDesktopVoiceBarStore.getState().chatOpen).toBe(false);
  });

  it('stays hidden while voice is off', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    state.providerId = 'off';
    const bar = await renderBar();
    expect(bar.current?.visible).toBe(false);
  });
});
