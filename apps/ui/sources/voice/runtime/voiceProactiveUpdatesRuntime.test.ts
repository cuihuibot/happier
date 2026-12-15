import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  refreshSessionMessages: vi.fn(async (_sessionId: string) => {}),
  ensureSessionVisibleForMessageRoute: vi.fn(async (_sessionId: string, _options?: unknown) => {}),
  getSessionBriefForVoiceTool: vi.fn(),
  sendTextUpdate: vi.fn(async (_text: string) => {}),
  consumers: new Set<string>(),
  registerSessionRealtimeTranscriptConsumer: vi.fn(),
}));

vi.mock('@/sync/runtime/sessionRealtimeTranscriptConsumers', () => ({
  registerSessionRealtimeTranscriptConsumer: mocks.registerSessionRealtimeTranscriptConsumer,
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
  beforeEach(() => {
    mocks.consumers.clear();
    mocks.registerSessionRealtimeTranscriptConsumer.mockImplementation((sessionId: string) => {
      mocks.consumers.add(sessionId);
      return () => mocks.consumers.delete(sessionId);
    });
  });

  afterEach(async () => {
    const { resetVoiceProactiveUpdates } = await import('./voiceProactiveUpdatesRuntime');
    resetVoiceProactiveUpdates();
    vi.clearAllMocks();
  });

  it('waits for a slow first load of a never-opened session before reading what it waits on', async () => {
    let loaded = false;
    mocks.refreshSessionMessages.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      loaded = true;
    });
    mocks.getSessionBriefForVoiceTool.mockImplementation(async () => ({
      ok: true,
      sessionId: 's1',
      title: 'Session voice-fix',
      state: loaded ? 'needs_you' : 'done_unreviewed',
      spoken: 'Session voice-fix is waiting on you.',
      lastResult: 'Done.',
      options: loaded ? [{ label: 'Merge', description: null }] : [],
      pendingPermission: null,
      lastError: null,
      latestMessage: { role: 'assistant', text: 'Done.', createdAt: Date.now() },
    }));
    const { notifyVoiceProactiveSessionChanged } = await import('./voiceProactiveUpdatesRuntime');

    notifyVoiceProactiveSessionChanged('s1');
    await vi.waitFor(() => expect(mocks.sendTextUpdate).toHaveBeenCalledTimes(1), { timeout: 5_000 });

    expect(mocks.ensureSessionVisibleForMessageRoute).toHaveBeenCalledWith('s1', { forceRefresh: true });
    expect(mocks.refreshSessionMessages).toHaveBeenCalledWith('s1');
    expect(mocks.sendTextUpdate.mock.calls[0]?.[0]).toContain('Session voice-fix is waiting on you.');
  });

  it('reads a session it is not showing as a transcript consumer, so an already-loaded transcript catches up', async () => {
    const consumedDuringRefresh: boolean[] = [];
    mocks.refreshSessionMessages.mockImplementation(async (sessionId: string) => {
      consumedDuringRefresh.push(mocks.consumers.has(sessionId));
    });
    mocks.getSessionBriefForVoiceTool.mockImplementation(async () => ({
      ok: true,
      sessionId: 's2',
      title: 'Setup accounts',
      state: 'needs_you',
      spoken: 'Setup accounts is waiting on you.',
      lastResult: 'Done.',
      options: [{ label: 'Confirm', description: null }],
      pendingPermission: null,
      lastError: null,
      latestMessage: { role: 'assistant', text: 'Done.', createdAt: Date.now() },
    }));
    const { notifyVoiceProactiveSessionChanged } = await import('./voiceProactiveUpdatesRuntime');

    notifyVoiceProactiveSessionChanged('s2');
    await vi.waitFor(() => expect(mocks.sendTextUpdate).toHaveBeenCalledTimes(1), { timeout: 5_000 });

    expect(consumedDuringRefresh).toEqual([true]);
    expect(mocks.registerSessionRealtimeTranscriptConsumer).toHaveBeenCalledWith('s2');
    expect(mocks.consumers.has('s2')).toBe(false);
  });
});
