import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

const tauri = vi.hoisted(() => ({ listeners: new Map<string, (payload: unknown) => void>() }));
const voice = vi.hoisted(() => ({
  settings: { providerId: 'local_conversation', adapters: { local_conversation: { conversationMode: 'agent' } } } as Record<string, unknown>,
  ensureBound: vi.fn(async (_params: Record<string, unknown>) => ({ conversationSessionId: 'conversation-1' })),
  sendComposerText: vi.fn(async (_params: Record<string, unknown>) => ({ ok: true, localId: 'l1', disposition: 'handoff_acknowledged' }) as Record<string, unknown>),
  submitMessage: vi.fn(async (..._args: unknown[]) => {}),
  toggle: vi.fn(async (_sessionId: string) => {}),
}));

vi.mock('@/utils/platform/tauri', () => ({
  isTauriDesktop: () => true,
  listenTauriEvent: async (event: string, handler: (payload: unknown) => void) => {
    tauri.listeners.set(event, handler);
    return () => tauri.listeners.delete(event);
  },
}));
vi.mock('@/sync/domains/state/storage', () => ({
  storage: { getState: () => ({ settings: { voice: voice.settings }, sessions: {} }) },
}));
vi.mock('@/sync/sync', () => ({ sync: { submitMessage: voice.submitMessage } }));
vi.mock('@/voice/sessionBinding/voiceSessionBindingRuntime', () => ({ voiceSessionBindingManager: { ensureBound: voice.ensureBound } }));
vi.mock('@/voice/sessionBinding/sendVoiceSessionComposerText', () => ({ sendVoiceSessionComposerText: voice.sendComposerText }));
vi.mock('@/voice/session/voiceAdapterRegistry', () => ({ getVoiceAdapterRegistry: () => ({ get: () => null }) }));
vi.mock('@/voice/local/localVoiceEngine', () => ({ toggleLocalVoiceTurn: vi.fn(async () => {}) }));
vi.mock('@/voice/session/voiceSession', () => ({
  voiceSessionManager: {
    toggle: voice.toggle,
    stop: vi.fn(async () => {}),
    interrupt: vi.fn(async () => {}),
    getSnapshot: () => ({ adapterId: null, sessionId: null, status: 'disconnected', mode: 'idle', canStop: false }),
  },
}));

async function flush() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

async function renderRuntime() {
  const { useDesktopVoiceBarActionRequests } = await import('./desktopVoiceBarRuntime');
  function Probe() {
    useDesktopVoiceBarActionRequests();
    return null;
  }
  const screen = await renderScreen(<Probe />);
  await flush();
  return screen;
}

async function emit(payload: unknown) {
  await act(async () => { tauri.listeners.get('desktop_voice_action_requested')?.(payload); });
  await flush();
}

describe('desktop voice bar runtime', () => {
  afterEach(async () => {
    tauri.listeners.clear();
    vi.clearAllMocks();
    const { useDesktopVoiceBarStore } = await import('./desktopVoiceBarStore');
    useDesktopVoiceBarStore.getState().reset();
  });

  it('sends typed chat text to the voice assistant conversation', async () => {
    await renderRuntime();
    await emit({ kind: 'sendText', text: 'Is the build green?', requestId: 'r1' });

    expect(voice.ensureBound).toHaveBeenCalledWith(expect.objectContaining({ adapterId: 'local_conversation', controlSessionId: expect.any(String) }));
    expect(voice.sendComposerText).toHaveBeenCalledWith(expect.objectContaining({ conversationSessionId: 'conversation-1', text: 'Is the build green?' }));
    const { useDesktopVoiceBarStore } = await import('./desktopVoiceBarStore');
    expect(useDesktopVoiceBarStore.getState().chatResult).toEqual({ requestId: 'r1', ok: true, error: null });
  });

  it('answers a waiting session the way the transcript option buttons do', async () => {
    await renderRuntime();
    await emit({ kind: 'answer', sessionId: 's1', option: 'Wait for the user' });

    expect(voice.submitMessage).toHaveBeenCalledWith('s1', 'Wait for the user', undefined, undefined, { callerSurface: 'message_option' });
  });

  it('starts the global voice assistant from the primary button when voice is off', async () => {
    await renderRuntime();
    await emit({ kind: 'primary' });

    expect(voice.toggle).toHaveBeenCalledWith('');
  });

  it('ignores malformed requests and stops listening on unmount', async () => {
    const screen = await renderRuntime();
    await emit({ kind: 'answer' });
    expect(voice.submitMessage).not.toHaveBeenCalled();

    await screen.unmount();
    expect(tauri.listeners.has('desktop_voice_action_requested')).toBe(false);
  });
});
