import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Message } from '@/sync/domains/messages/messageTypes';
import { storage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { createReducer } from '@/sync/reducer/reducer';
import type { SessionMessages } from '@/sync/store/domains/messages';
import { useVoiceTargetStore } from '@/voice/runtime/voiceTargetStore';

import { getSessionBriefForVoiceTool, listSessionsNeedingAttentionForVoiceTool, listSessionsNeedingYouForDesktop } from './sessionBrief';

const NOW = 1_700_000_000_000;

function createSession(id: string, title: string, overrides: Partial<Session> = {}): Session {
  return {
    id,
    seq: 5,
    createdAt: 0,
    updatedAt: NOW - 60_000,
    active: true,
    activeAt: NOW - 60_000,
    metadata: { path: `/repo/${id}`, host: 'mac', summary: { text: title, updatedAt: 0 } },
    metadataVersion: 0,
    agentState: null,
    agentStateVersion: 0,
    thinking: false,
    thinkingAt: 0,
    presence: 'online',
    latestTurnStatus: 'completed',
    latestTurnStatusObservedAt: NOW - 60_000,
    pendingRequestObservedAt: null,
    lastViewedSessionSeq: 5,
    ...overrides,
  } as Session;
}

function loadedMessages(messages: readonly Message[], isLoaded = true): SessionMessages {
  const messagesById = Object.fromEntries(messages.map((message) => [message.id, message]));
  return {
    messageIdsOldestFirst: messages.map((message) => message.id),
    messagesById,
    messagesMap: messagesById,
    reducerState: createReducer(),
    latestThinkingMessageId: null,
    latestThinkingMessageActivityAtMs: null,
    latestReadyEventSeq: null,
    latestReadyEventAt: null,
    messagesVersion: 0,
    lastAppliedAgentStateVersion: null,
    isLoaded,
  };
}

function setStore(sessions: readonly Session[], sessionMessages: Record<string, SessionMessages> = {}) {
  storage.setState((current) => ({
    ...current,
    sessions: Object.fromEntries(sessions.map((session) => [session.id, session])),
    sessionMessages,
  }));
}

afterEach(() => {
  setStore([]);
  useVoiceTargetStore.setState({ primaryActionSessionId: null, lastFocusedSessionId: null });
});

describe('getSessionBriefForVoiceTool', () => {
  it('resolves a loosely spoken title and briefs the latest request and result', async () => {
    setStore(
      [createSession('s1', 'Auth refactor for login'), createSession('s2', 'Billing export')],
      {
        s1: loadedMessages([
          { id: 'u1', seq: 6, kind: 'user-text', localId: null, createdAt: NOW - 20 * 60_000, text: 'Move login to the token service' },
          { id: 'a1', seq: 7, kind: 'agent-text', localId: null, createdAt: NOW - 5 * 60_000, text: 'Moved login to the token service. Should I also migrate signup?' },
        ]),
      },
    );

    const result = await getSessionBriefForVoiceTool({ sessionTitle: 'the auth one' }, { nowMs: () => NOW });

    expect(result).toMatchObject({
      ok: true,
      sessionId: 's1',
      title: 'Auth refactor for login',
      project: 's1',
      state: 'needs_you',
      lastUserRequest: 'Move login to the token service',
      pendingQuestion: 'Should I also migrate signup?',
    });
  });

  it('asks for clarification when a title matches several sessions', async () => {
    setStore([createSession('s1', 'Auth api'), createSession('s2', 'Auth ui')]);

    const result = await getSessionBriefForVoiceTool({ sessionTitle: 'auth' });

    expect(result).toMatchObject({ ok: false, errorCode: 'session_ambiguous' });
    expect(result.ok ? [] : result.candidates?.map((candidate) => candidate.sessionId)).toEqual(['s1', 's2']);
  });

  it('falls back to the focused session and loads its transcript first', async () => {
    setStore([createSession('s1', 'Docs site')], { s1: loadedMessages([], false) });
    useVoiceTargetStore.setState({ primaryActionSessionId: 's1' });
    const ensureMessagesLoaded = vi.fn(async (sessionId: string) => {
      storage.setState((current) => ({
        ...current,
        sessionMessages: {
          [sessionId]: loadedMessages([
            { id: 'u1', seq: 6, kind: 'user-text', localId: null, createdAt: NOW - 60_000, text: 'Build the docs' },
            { id: 'a1', seq: 7, kind: 'agent-text', localId: null, createdAt: NOW - 30_000, text: 'Docs build cleanly now.' },
          ]),
        },
      }));
    });

    const result = await getSessionBriefForVoiceTool({}, { ensureMessagesLoaded, nowMs: () => NOW });

    expect(ensureMessagesLoaded).toHaveBeenCalledWith('s1');
    expect(result).toMatchObject({ ok: true, state: 'done_unreviewed', spoken: 'Docs site finished just now: Docs build cleanly now.' });
  });

  it('refreshes an already loaded transcript so the brief includes the newest message', async () => {
    setStore([createSession('s1', 'Docs site')], {
      s1: loadedMessages([
        { id: 'u1', seq: 6, kind: 'user-text', localId: null, createdAt: NOW - 60_000, text: 'Build the docs' },
      ]),
    });
    const ensureMessagesLoaded = vi.fn(async (sessionId: string) => {
      storage.setState((current) => ({
        ...current,
        sessionMessages: {
          [sessionId]: loadedMessages([
            { id: 'u1', seq: 6, kind: 'user-text', localId: null, createdAt: NOW - 60_000, text: 'Build the docs' },
            { id: 'a1', seq: 7, kind: 'agent-text', localId: null, createdAt: NOW - 1_000, text: 'Docs are ready.\n<options>\n<option>Publish</option>\n</options>' },
          ]),
        },
      }));
    });

    const result = await getSessionBriefForVoiceTool({ sessionId: 's1' }, { ensureMessagesLoaded, nowMs: () => NOW });

    expect(ensureMessagesLoaded).toHaveBeenCalledWith('s1');
    expect(result).toMatchObject({
      ok: true,
      latestMessage: { role: 'assistant', text: 'Docs are ready.' },
      options: [{ label: 'Publish', description: null }],
    });
  });

  it('reports when nothing is specified or in focus', async () => {
    setStore([createSession('s1', 'Docs site')]);
    expect(await getSessionBriefForVoiceTool({})).toMatchObject({ ok: false, errorCode: 'session_not_specified' });
  });
});

describe('listSessionsNeedingAttentionForVoiceTool', () => {
  it('lists active sessions needing the user, skipping archived and inactive ones', async () => {
    setStore([
      createSession('p', 'Payments', {
        agentState: { requests: { r1: { tool: 'Bash', arguments: { command: 'yarn deploy' }, createdAt: NOW - 1_000 } } },
        pendingRequestObservedAt: NOW - 1_000,
      } as Partial<Session>),
      createSession('d', 'Docs', { seq: 9, lastViewedSessionSeq: 5 }),
      createSession('x', 'Archived thing', { seq: 9, lastViewedSessionSeq: 5, archivedAt: NOW - 1 }),
      createSession('o', 'Offline thing', { seq: 9, lastViewedSessionSeq: 5, active: false }),
    ]);

    const summary = await listSessionsNeedingAttentionForVoiceTool({}, { nowMs: () => NOW });

    expect(summary.items.map((item) => item.sessionId)).toEqual(['p', 'd']);
    expect(summary.spoken).toBe('Payments wants permission to run yarn deploy and Docs finished.');
  });
});

describe('sessions known only as list renderables', () => {
  function setRenderablesOnly(sessions: readonly Session[]) {
    storage.setState((current) => ({
      ...current,
      sessions: {},
      sessionMessages: {},
      sessionListRenderables: Object.fromEntries(sessions.map((session) => [session.id, session])),
    }) as never);
  }
  function hydrator(sessions: readonly Session[]) {
    return vi.fn(async (sessionId: string) => {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) return;
      storage.setState((current) => ({ ...current, sessions: { ...current.sessions, [sessionId]: session } }));
    });
  }
  afterEach(() => {
    storage.setState((current) => ({ ...current, sessionListRenderables: {} }) as never);
  });

  it('hydrates the matched session before briefing it', async () => {
    const all = [createSession('s1', 'Billing tests'), createSession('s2', 'Docs site')];
    setRenderablesOnly(all);
    const ensureSessionHydrated = hydrator(all);

    const result = await getSessionBriefForVoiceTool({ sessionTitle: 'Billing tests' }, { ensureSessionHydrated, nowMs: () => NOW });

    expect(ensureSessionHydrated).toHaveBeenCalledWith('s1');
    expect(result).toMatchObject({ ok: true, sessionId: 's1', title: 'Billing tests' });
  });

  it('refreshes an already loaded session so a just-approved request is not reported as pending', async () => {
    const stale = createSession('s1', 'Billing tests');
    setStore([stale]);
    const ensureSessionHydrated = vi.fn(async (sessionId: string) => {
      storage.setState((current) => ({ ...current, sessions: { ...current.sessions, [sessionId]: { ...stale, updatedAt: NOW } } }));
    });

    await getSessionBriefForVoiceTool({ sessionTitle: 'Billing tests' }, { ensureSessionHydrated, nowMs: () => NOW });

    expect(ensureSessionHydrated).toHaveBeenCalledWith('s1');
  });

  it('reports not found when hydration cannot load the session', async () => {
    setRenderablesOnly([createSession('s1', 'Billing tests')]);

    const result = await getSessionBriefForVoiceTool({ sessionTitle: 'Billing tests' }, { ensureSessionHydrated: async () => undefined });

    expect(result).toMatchObject({ ok: false, errorCode: 'session_not_found' });
  });

  it('hydrates every active session before triaging attention', async () => {
    const all = [
      createSession('s1', 'Billing tests', { thinking: true, thinkingAt: NOW - 1_000, latestTurnStatus: 'running' as Session['latestTurnStatus'] }),
      createSession('s2', 'Docs site', { active: false }),
    ];
    setRenderablesOnly(all);
    const ensureSessionHydrated = hydrator(all);

    const result = await listSessionsNeedingAttentionForVoiceTool({ includeWorking: true }, { ensureSessionHydrated, nowMs: () => NOW });

    expect(ensureSessionHydrated).toHaveBeenCalledWith('s1');
    expect(result.counts.working).toBe(1);
  });
});

describe('listSessionsNeedingYouForDesktop', () => {
  it('lists only sessions waiting on you, with the full reply and its options for the floating bar', () => {
    setStore(
      [createSession('s1', 'AutoCAD MCP research'), createSession('s2', 'Docs site'), createSession('s3', 'Old', { active: false })],
      {
        s1: loadedMessages([
          { id: 'u1', seq: 6, kind: 'user-text', localId: null, createdAt: NOW - 20 * 60_000, text: 'Install on the last machine' },
          {
            id: 'a1', seq: 7, kind: 'agent-text', localId: null, createdAt: NOW - 60_000,
            text: 'UBJN6NM is untested; the bundle is in /Users/me/dwg-mcp.\n\n<options>\n<option>Wait for the user</option>\n<option>Start AutoCAD now</option>\n</options>',
          },
        ]),
        s2: loadedMessages([
          { id: 'u2', seq: 6, kind: 'user-text', localId: null, createdAt: NOW - 20 * 60_000, text: 'Build the docs' },
          { id: 'a2', seq: 7, kind: 'agent-text', localId: null, createdAt: NOW - 30_000, text: 'Docs build cleanly now.' },
        ]),
      },
    );

    const items = listSessionsNeedingYouForDesktop({ nowMs: NOW });

    expect(items.map((item) => item.brief.sessionId)).toEqual(['s1']);
    expect(items[0]?.hasPendingRequest).toBe(false);
    expect(items[0]?.brief.options.map((option) => option.label)).toEqual(['Wait for the user', 'Start AutoCAD now']);
    expect(items[0]?.brief.latestMessage?.text).toContain('/Users/me/dwg-mcp');
    expect(items[0]?.brief.latestMessage?.text).not.toContain('<options>');
  });
});
