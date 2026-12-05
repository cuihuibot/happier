import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  refreshSessionMessages: vi.fn(async (_sessionId: string) => {}),
  ensureSessionVisibleForMessageRoute: vi.fn(async (_sessionId: string, _options?: unknown) => {}),
  getSessionBriefForVoiceTool: vi.fn(),
  sendTextUpdate: vi.fn(async (_text: string) => {}),
}));

vi.mock('@/sync/sync', () => ({
  sync: {
    refreshSessionMessages: mocks.refreshSessionMessages,
    ensureSessionVisibleForMessageRoute: mocks.ensureSessionVisibleForMessageRoute,
  },
}));
vi.mock('@/sync/domains/state/storage', () => ({
  storage: {
    getState: () => ({
      settings: { voice: { providerId: 'local_conversation', adapters: { local_conversation: { conversationMode: 'agent', agent: {} } } } },
    }),
  },
}));
vi.mock('@/voice/local/localVoiceEngine', () => ({ canSpeakLocalVoiceUpdateNow: () => true }));
vi.mock('@/voice/local/localVoiceState', () => ({
  getLocalVoiceState: () => ({ sessionId: null }),
  subscribeLocalVoiceState: () => () => {},
}));
vi.mock('@/voice/context/resolveActiveLocalVoiceAgentBinding', () => ({
  resolveActiveLocalVoiceAgentBinding: () => ({ sendTextUpdate: mocks.sendTextUpdate }),
}));
vi.mock('@/voice/tools/actionImpl/sessionBrief', () => ({ getSessionBriefForVoiceTool: mocks.getSessionBriefForVoiceTool }));

describe('voice proactive updates runtime', () => {
  afterEach(async () => {
    const { resetVoiceProactiveUpdates } = await import('./voiceProactiveUpdatesRuntime');
    resetVoiceProactiveUpdates();
    vi.clearAllMocks();
  });

  it('loads a session that was never opened, and its newest messages, before reading what it waits on', async () => {
    mocks.getSessionBriefForVoiceTool.mockImplementation(async (_params, deps) => {
      await deps?.ensureSessionHydrated?.('s1');
      await deps?.ensureMessagesLoaded?.('s1');
      return {
        ok: true,
        sessionId: 's1',
        title: 'Session voice-fix',
        state: 'needs_you',
        spoken: 'Session voice-fix is waiting on you.',
        lastResult: 'Done.',
        options: [{ label: 'Merge', description: null }],
        pendingPermission: null,
        lastError: null,
        latestMessage: { role: 'assistant', text: 'Done.', createdAt: Date.now() },
      };
    });
    const { notifyVoiceProactiveSessionChanged } = await import('./voiceProactiveUpdatesRuntime');

    notifyVoiceProactiveSessionChanged('s1');
    await vi.waitFor(() => expect(mocks.sendTextUpdate).toHaveBeenCalledTimes(1));

    expect(mocks.ensureSessionVisibleForMessageRoute).toHaveBeenCalledWith('s1', { forceRefresh: true });
    expect(mocks.refreshSessionMessages).toHaveBeenCalledWith('s1');
    expect(mocks.sendTextUpdate.mock.calls[0]?.[0]).toContain('Session voice-fix is waiting on you.');
  });
});
