import { afterEach, describe, expect, it } from 'vitest';

import { storage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';

import { listSessionsForVoiceTool } from './sessionList';

const NOW = 1_700_000_000_000;

function createSession(id: string, title: string, updatedAt: number): Session {
  return {
    id,
    seq: 1,
    createdAt: 0,
    updatedAt,
    active: true,
    activeAt: updatedAt,
    metadata: { path: `/repo/${id}`, host: 'mac', summary: { text: title, updatedAt: 0 } },
    metadataVersion: 0,
    agentState: null,
    agentStateVersion: 0,
    thinking: false,
    thinkingAt: 0,
    presence: 'online',
  } as Session;
}

function setSessions(sessions: readonly Session[]) {
  storage.setState((current) => ({
    ...current,
    sessions: Object.fromEntries(sessions.map((session) => [session.id, session])),
  }));
}

describe('listSessionsForVoiceTool query', () => {
  afterEach(() => {
    storage.setState((current) => ({ ...current, sessions: {} }));
  });

  it('finds a session by a partly misheard title, best match first, regardless of recency', async () => {
    setSessions([
      createSession('recent', 'Fix login page', NOW),
      createSession('other', 'Outage postmortem notes', NOW - 1_000),
      createSession('target', 'Investigate Arch01 outage', NOW - 10_000_000),
    ]);

    const result = await listSessionsForVoiceTool({ query: 'investigate part 01 outage', limit: 1 });

    expect(result.sessions.map((session) => session.id)).toEqual(['target']);
  });

  it('matches Vietnamese titles without diacritics and excludes unrelated sessions', async () => {
    setSessions([
      createSession('vi', 'Đánh giá giọng nói tiếng Việt', NOW - 5_000),
      createSession('en', 'Refactor billing', NOW),
    ]);

    const result = await listSessionsForVoiceTool({ query: 'danh gia giong noi' });

    expect(result.sessions.map((session) => session.id)).toEqual(['vi']);
  });
});
