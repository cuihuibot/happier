import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createVoiceProactiveAnnouncer,
  type VoiceProactiveBrief,
  type VoiceProactiveLevel,
} from './voiceProactiveUpdates';

type Harness = ReturnType<typeof createHarness>;

function createHarness(initial: { level?: VoiceProactiveLevel } = {}) {
  const briefs = new Map<string, VoiceProactiveBrief>();
  const spoken: string[] = [];
  const state = {
    level: initial.level ?? ('needs_you_and_errors' as VoiceProactiveLevel),
    busy: false,
    voiceStartedAt: null as number | null,
    deliveries: [] as Array<'delivered' | 'lost'>,
  };
  const announcer = createVoiceProactiveAnnouncer({
    getLevel: () => state.level,
    isBusy: () => state.busy,
    getVoiceStartedAt: () => state.voiceStartedAt,
    readBrief: async (sessionId) => briefs.get(sessionId) ?? null,
    speak: (text) => {
      spoken.push(text);
      const outcome = state.deliveries.shift();
      return outcome ? Promise.resolve(outcome) : undefined;
    },
  });
  return { announcer, briefs, spoken, state };
}

function brief(overrides: Partial<VoiceProactiveBrief> & Pick<VoiceProactiveBrief, 'sessionId' | 'state'>): VoiceProactiveBrief {
  return {
    title: overrides.sessionId,
    spoken: `${overrides.sessionId} spoken`,
    signature: `${overrides.state}:1`,
    ...overrides,
  };
}

async function flush(h: Harness, ms = 0) {
  await vi.advanceTimersByTimeAsync(ms);
}

describe('createVoiceProactiveAnnouncer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('speaks the brief when a session needs the user', async () => {
    const h = createHarness();
    h.briefs.set('a', brief({ sessionId: 'a', state: 'needs_you', title: 'API refactor', spoken: 'API refactor needs your permission to run yarn db:migrate. Approve or deny?' }));
    h.announcer.notifySessionChanged('a');
    await flush(h);
    expect(h.spoken).toEqual(['API refactor needs your permission to run yarn db:migrate. Approve or deny?']);
  });

  it('speaks errors with the default level but not finished sessions', async () => {
    const h = createHarness();
    h.briefs.set('a', brief({ sessionId: 'a', state: 'error', spoken: 'A hit an error.' }));
    h.briefs.set('b', brief({ sessionId: 'b', state: 'done_unreviewed', title: 'Billing tests' }));
    h.announcer.notifySessionChanged('b');
    await flush(h, 100);
    expect(h.spoken).toEqual([]);
    h.announcer.notifySessionChanged('a');
    await flush(h);
    expect(h.spoken).toEqual(['A hit an error.']);
  });

  it('never speaks while the proactivity level is off', async () => {
    const h = createHarness({ level: 'off' });
    h.briefs.set('a', brief({ sessionId: 'a', state: 'needs_you' }));
    h.announcer.notifySessionChanged('a');
    await flush(h, 60_000);
    expect(h.spoken).toEqual([]);
  });

  it('never announces working or idle sessions', async () => {
    const h = createHarness({ level: 'all' });
    h.briefs.set('a', brief({ sessionId: 'a', state: 'working' }));
    h.briefs.set('b', brief({ sessionId: 'b', state: 'idle' }));
    h.announcer.notifySessionChanged('a');
    h.announcer.notifySessionChanged('b');
    await flush(h, 60_000);
    expect(h.spoken).toEqual([]);
  });

  it('batches finished sessions into one sentence when level is all', async () => {
    const h = createHarness({ level: 'all' });
    h.briefs.set('a', brief({ sessionId: 'a', state: 'done_unreviewed', title: 'Billing tests' }));
    h.briefs.set('b', brief({ sessionId: 'b', state: 'done_unreviewed', title: 'Docs site' }));
    h.announcer.notifySessionChanged('a');
    h.announcer.notifySessionChanged('b');
    await flush(h);
    expect(h.spoken).toEqual(['Billing tests and Docs site finished.']);
  });

  it('puts needs-you items before errors before finished in one merged utterance', async () => {
    const h = createHarness({ level: 'all' });
    h.briefs.set('d', brief({ sessionId: 'd', state: 'done_unreviewed', title: 'Docs site' }));
    h.briefs.set('e', brief({ sessionId: 'e', state: 'error', spoken: 'Search hit an error.' }));
    h.briefs.set('n', brief({ sessionId: 'n', state: 'needs_you', spoken: 'API refactor needs approval.' }));
    h.announcer.notifySessionChanged('d');
    h.announcer.notifySessionChanged('e');
    h.announcer.notifySessionChanged('n');
    await flush(h);
    expect(h.spoken).toEqual(['API refactor needs approval. Search hit an error. Docs site finished.']);
  });

  it('mentions at most two detailed items and counts the rest', async () => {
    const h = createHarness();
    for (const id of ['a', 'b', 'c', 'd']) {
      h.briefs.set(id, brief({ sessionId: id, state: 'needs_you', spoken: `${id} needs you.` }));
      h.announcer.notifySessionChanged(id);
    }
    await flush(h);
    expect(h.spoken).toEqual(['a needs you. b needs you. 2 more sessions need you.']);
  });

  it('does not announce the same state twice for one session', async () => {
    const h = createHarness();
    h.briefs.set('a', brief({ sessionId: 'a', state: 'needs_you', signature: 'needs_you:req1' }));
    h.announcer.notifySessionChanged('a');
    await flush(h);
    h.announcer.notifySessionChanged('a');
    await flush(h, 60_000);
    expect(h.spoken).toHaveLength(1);
  });

  it('re-checks briefly when a change is reported before the new reply has synced', async () => {
    const h = createHarness();
    h.briefs.set('a', brief({ sessionId: 'a', state: 'needs_you', signature: 'needs_you:r1', spoken: 'first' }));
    h.announcer.notifySessionChanged('a');
    await flush(h);
    await flush(h, 20_000);

    h.announcer.notifySessionChanged('a');
    await flush(h);
    expect(h.spoken).toEqual(['first']);

    h.briefs.set('a', brief({ sessionId: 'a', state: 'needs_you', signature: 'needs_you:r2', spoken: 'second' }));
    await flush(h, 2_500);
    expect(h.spoken).toEqual(['first', 'second']);
  });

  it('stops re-checking an unchanged session after a few seconds', async () => {
    const h = createHarness();
    h.briefs.set('a', brief({ sessionId: 'a', state: 'needs_you', signature: 'needs_you:r1', spoken: 'first' }));
    h.announcer.notifySessionChanged('a');
    await flush(h);
    await flush(h, 20_000);
    h.announcer.notifySessionChanged('a');
    await flush(h, 30_000);

    h.briefs.set('a', brief({ sessionId: 'a', state: 'needs_you', signature: 'needs_you:r2', spoken: 'late' }));
    await flush(h, 60_000);
    expect(h.spoken).toEqual(['first']);
  });

  it('announces again when the update was lost to a connection drop', async () => {
    const h = createHarness();
    h.state.deliveries = ['lost', 'delivered'];
    h.briefs.set('a', brief({ sessionId: 'a', state: 'needs_you', signature: 'needs_you:r1', spoken: 'first' }));
    h.announcer.notifySessionChanged('a');
    await flush(h);
    expect(h.spoken).toEqual(['first']);

    await flush(h, 10_100);
    expect(h.spoken).toEqual(['first', 'first']);

    await flush(h, 60_000);
    expect(h.spoken).toEqual(['first', 'first']);
  });

  it('gives up on a lost update after three attempts', async () => {
    const h = createHarness();
    h.state.deliveries = ['lost', 'lost', 'lost', 'lost'];
    h.briefs.set('a', brief({ sessionId: 'a', state: 'needs_you', signature: 'needs_you:r1', spoken: 'first' }));
    h.announcer.notifySessionChanged('a');
    await flush(h);
    await flush(h, 120_000);
    expect(h.spoken).toEqual(['first', 'first', 'first']);
  });

  it('does not resend a lost update once the session has moved on', async () => {
    const h = createHarness();
    h.state.deliveries = ['lost'];
    h.briefs.set('a', brief({ sessionId: 'a', state: 'needs_you', signature: 'needs_you:r1', spoken: 'first' }));
    h.announcer.notifySessionChanged('a');
    await flush(h);
    h.briefs.set('a', brief({ sessionId: 'a', state: 'working', signature: 'working:1' }));
    await flush(h, 60_000);
    expect(h.spoken).toEqual(['first']);
  });

  it('announces again when the same session enters a new request', async () => {
    const h = createHarness();
    h.briefs.set('a', brief({ sessionId: 'a', state: 'needs_you', signature: 'needs_you:req1', spoken: 'first' }));
    h.announcer.notifySessionChanged('a');
    await flush(h);
    h.briefs.set('a', brief({ sessionId: 'a', state: 'needs_you', signature: 'needs_you:req2', spoken: 'second' }));
    h.announcer.notifySessionChanged('a');
    await flush(h, 20_000);
    expect(h.spoken).toEqual(['first', 'second']);
  });

  it('does not announce a result from before voice updates started, even when it is reported later', async () => {
    const h = createHarness();
    const startedAt = Date.now();
    h.briefs.set('old', brief({ sessionId: 'old', state: 'needs_you', spoken: 'old result', changedAt: startedAt - 10 * 60_000 }));
    h.briefs.set('new', brief({ sessionId: 'new', state: 'needs_you', spoken: 'new result', changedAt: startedAt - 5_000 }));
    h.announcer.notifySessionChanged('old');
    h.announcer.notifySessionChanged('new');
    await flush(h);
    h.announcer.notifySessionChanged('old');
    await flush(h, 60_000);
    expect(h.spoken).toEqual(['new result']);
  });

  it('keeps checking a session that is still finishing, and announces it once it waits on you', async () => {
    const h = createHarness();
    h.briefs.set('a', brief({ sessionId: 'a', state: 'working', spoken: 'still working' }));
    h.announcer.notifySessionChanged('a');
    await flush(h);
    expect(h.spoken).toEqual([]);

    h.briefs.set('a', brief({ sessionId: 'a', state: 'needs_you', spoken: 'Revit is waiting on you.' }));
    await flush(h, 3_000);
    expect(h.spoken).toEqual(['Revit is waiting on you.']);
  });

  it('stops checking a session that keeps working', async () => {
    const h = createHarness();
    h.briefs.set('a', brief({ sessionId: 'a', state: 'working' }));
    h.announcer.notifySessionChanged('a');
    await flush(h, 120_000);

    h.briefs.set('a', brief({ sessionId: 'a', state: 'needs_you', spoken: 'late' }));
    await flush(h, 60_000);
    expect(h.spoken).toEqual([]);
  });

  it('does not announce what a session said before voice was turned on', async () => {
    const h = createHarness();
    await flush(h, 24 * 60 * 60_000);
    h.state.voiceStartedAt = Date.now();
    h.briefs.set('old', brief({ sessionId: 'old', state: 'needs_you', spoken: 'yesterday', changedAt: Date.now() - 17 * 60 * 60_000 }));
    h.announcer.notifySessionChanged('old');
    await flush(h);
    expect(h.spoken).toEqual([]);
  });

  it('rate limits to one utterance per 20 seconds and merges what arrives in between', async () => {
    const h = createHarness();
    h.briefs.set('a', brief({ sessionId: 'a', state: 'needs_you', spoken: 'a needs you.' }));
    h.announcer.notifySessionChanged('a');
    await flush(h);
    h.briefs.set('b', brief({ sessionId: 'b', state: 'needs_you', spoken: 'b needs you.' }));
    h.briefs.set('c', brief({ sessionId: 'c', state: 'error', spoken: 'c hit an error.' }));
    h.announcer.notifySessionChanged('b');
    await flush(h, 5_000);
    h.announcer.notifySessionChanged('c');
    await flush(h, 14_000);
    expect(h.spoken).toEqual(['a needs you.']);
    await flush(h, 1_000);
    expect(h.spoken).toEqual(['a needs you.', 'b needs you. c hit an error.']);
  });

  it('queues while the user is speaking and speaks at the next pause', async () => {
    const h = createHarness();
    h.state.busy = true;
    h.briefs.set('a', brief({ sessionId: 'a', state: 'needs_you', spoken: 'a needs you.' }));
    h.announcer.notifySessionChanged('a');
    await flush(h, 10_000);
    expect(h.spoken).toEqual([]);
    h.state.busy = false;
    await flush(h, 2_000);
    expect(h.spoken).toEqual(['a needs you.']);
  });

  it('drops a queued update when the session changed state in the meantime', async () => {
    const h = createHarness();
    h.state.busy = true;
    h.briefs.set('a', brief({ sessionId: 'a', state: 'needs_you' }));
    h.announcer.notifySessionChanged('a');
    await flush(h, 1_000);
    h.briefs.set('a', brief({ sessionId: 'a', state: 'working', signature: 'working:1' }));
    h.state.busy = false;
    await flush(h, 5_000);
    expect(h.spoken).toEqual([]);
  });

  it('ignores sessions whose brief is unavailable', async () => {
    const h = createHarness();
    h.announcer.notifySessionChanged('missing');
    await flush(h, 5_000);
    expect(h.spoken).toEqual([]);
  });

  it('stops everything after dispose', async () => {
    const h = createHarness();
    h.state.busy = true;
    h.briefs.set('a', brief({ sessionId: 'a', state: 'needs_you' }));
    h.announcer.notifySessionChanged('a');
    h.announcer.dispose();
    h.state.busy = false;
    await flush(h, 60_000);
    expect(h.spoken).toEqual([]);
  });
});
