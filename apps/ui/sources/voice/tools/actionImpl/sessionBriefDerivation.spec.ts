import { describe, expect, it } from 'vitest';

import type { Message, ToolCall } from '@/sync/domains/messages/messageTypes';

import {
  deriveSessionBrief,
  describePermissionTarget,
  formatSpokenAge,
  sanitizeForSpeech,
  summarizeSessionsNeedingAttention,
  type DeriveSessionBriefInput,
} from './sessionBriefDerivation';

const NOW = 1_700_000_000_000;
let seq = 0;

function user(text: string, minutesAgo = 30): Message {
  seq += 1;
  return { kind: 'user-text', id: `u${seq}`, seq, localId: null, createdAt: NOW - minutesAgo * 60_000, text };
}

function agent(text: string, minutesAgo = 10): Message {
  seq += 1;
  return { kind: 'agent-text', id: `a${seq}`, seq, localId: null, createdAt: NOW - minutesAgo * 60_000, text };
}

function tool(name: string, input: unknown, state: ToolCall['state'], result?: unknown, minutesAgo = 15): Message {
  seq += 1;
  const createdAt = NOW - minutesAgo * 60_000;
  return {
    kind: 'tool-call',
    id: `t${seq}`,
    seq,
    localId: null,
    createdAt,
    children: [],
    tool: { name, input, state, result, createdAt, startedAt: createdAt, completedAt: createdAt, description: null },
  };
}

function input(overrides: Partial<DeriveSessionBriefInput>): DeriveSessionBriefInput {
  return {
    sessionId: 's1',
    title: 'Auth refactor',
    project: 'webapp',
    working: false,
    latestTurnStatus: 'completed',
    lastViewedSeq: null,
    messages: [],
    permissionRequests: [],
    userActionRequests: [],
    workState: null,
    nowMs: NOW,
    ...overrides,
  };
}

describe('deriveSessionBrief', () => {
  it('reports a finished, unviewed session with its result, change count and test outcome (E1)', () => {
    const messages = [
      user('Refactor the login flow to use the new token service'),
      tool('Edit', { file_path: '/repo/src/auth/login.ts' }, 'completed'),
      tool('Edit', { file_path: '/repo/src/auth/token.ts' }, 'completed'),
      tool('Bash', { command: 'yarn test auth' }, 'completed', { stdout: 'Tests: 12 passed, 12 total' }),
      agent('Refactored the login flow onto the token service. All auth tests pass.'),
    ];
    const brief = deriveSessionBrief(input({ messages, lastViewedSeq: 0 }));

    expect(brief.state).toBe('done_unreviewed');
    expect(brief.filesChanged).toBe(2);
    expect(brief.testsHint).toBe('pass');
    expect(brief.lastUserRequest).toBe('Refactor the login flow to use the new token service');
    expect(brief.suggestedNext).toBe('Review what it finished');
    expect(brief.spoken).toBe('Auth refactor finished 10 minutes ago: Refactored the login flow onto the token service.');
  });

  it('puts a pending permission first and phrases it in plain words (E2)', () => {
    const brief = deriveSessionBrief(input({
      working: true,
      messages: [user('Run the migrations')],
      permissionRequests: [{ id: 'p1', tool: 'Bash', arguments: { command: 'yarn db:migrate' } }],
    }));

    expect(brief.state).toBe('needs_you');
    expect(brief.pendingPermission).toEqual({ tool: 'Bash', target: 'run yarn db:migrate', requestId: 'p1' });
    expect(brief.suggestedNext).toBe('Approve or deny: run yarn db:migrate');
    expect(brief.spoken).toBe('Auth refactor needs your permission to run yarn db:migrate. Approve or deny?');
  });

  it('treats a question at the end of an idle turn as needing the user, not as a decision (E3)', () => {
    const brief = deriveSessionBrief(input({
      messages: [user('Pick a cache strategy'), agent('I compared both options. Should I use Redis or the in-memory cache?')],
    }));

    expect(brief.state).toBe('needs_you');
    expect(brief.pendingQuestion).toBe('Should I use Redis or the in-memory cache?');
    expect(brief.suggestedNext).toBe('Answer its question');
    expect(brief.spoken).toContain("It's asking: Should I use Redis or the in-memory cache?");
  });

  it('reads pending AskUserQuestion requests as the question', () => {
    const brief = deriveSessionBrief(input({
      working: true,
      userActionRequests: [{ id: 'q1', tool: 'AskUserQuestion', arguments: { questions: [{ question: 'Which branch should I target?' }] } }],
    }));

    expect(brief.state).toBe('needs_you');
    expect(brief.pendingQuestion).toBe('Which branch should I target?');
  });

  it('reports a stopped session whose last tool failed as an error with a short reason (E4)', () => {
    const brief = deriveSessionBrief(input({
      latestTurnStatus: 'failed',
      messages: [
        user('Fix the build'),
        tool('Bash', { command: 'yarn build' }, 'error', { stderr: 'error TS2304: Cannot find name foo.\nmore detail' }),
      ],
    }));

    expect(brief.state).toBe('error');
    expect(brief.lastError).toBe('Bash yarn build failed: error TS2304: Cannot find name foo.');
    expect(brief.suggestedNext).toBe('Ask it to fix the error');
    expect(brief.spoken).toContain('Want me to ask it to fix that?');
  });

  it('reports working sessions with todo progress and hides transient tool failures', () => {
    const brief = deriveSessionBrief(input({
      working: true,
      messages: [user('Add rate limiting'), tool('Read', { file_path: '/repo/missing.ts' }, 'error', 'not found')],
      legacyTodos: [
        { content: 'Add middleware', status: 'completed' },
        { content: 'Write tests', status: 'in_progress' },
        { content: 'Update docs', status: 'pending' },
      ],
    }));

    expect(brief.state).toBe('working');
    expect(brief.lastError).toBeNull();
    expect(brief.progress).toEqual({ done: 1, total: 3, current: 'Write tests' });
    expect(brief.spoken).toBe('Auth refactor is still working on add rate limiting, 1 of 3 todos done. Right now: Write tests.');
  });

  it('is idle once the latest result has been viewed', () => {
    const messages = [user('Hi'), agent('All done.')];
    const brief = deriveSessionBrief(input({ messages, lastViewedSeq: 10_000 }));

    expect(brief.state).toBe('idle');
    expect(brief.suggestedNext).toBe('Give it a next task');
  });

  it('keeps spoken text short and free of code, URLs and full paths (E8)', () => {
    const long = `Done. ${'word '.repeat(80)}`;
    const brief = deriveSessionBrief(input({ messages: [user('go'), agent(long)], lastViewedSeq: 0 }));
    expect(brief.spoken.split(/\s+/).length).toBeLessThanOrEqual(51);

    expect(sanitizeForSpeech('See ```ts\nconst x = 1;\n``` at https://example.com/a and /Users/me/repo/src/app.ts'))
      .toBe('See (code) at a link and app.ts');
  });
});

describe('describePermissionTarget', () => {
  it('phrases common tools in plain words', () => {
    expect(describePermissionTarget('Edit', { file_path: '/repo/src/auth.ts' })).toBe('edit auth.ts');
    expect(describePermissionTarget('Write', {})).toBe('edit a file');
    expect(describePermissionTarget('WebFetch', { url: 'https://x' })).toBe('access the web');
    expect(describePermissionTarget('mcp__db__query', {})).toBe('use the mcp__db__query tool');
  });
});

describe('formatSpokenAge', () => {
  it('uses spoken phrases', () => {
    expect(formatSpokenAge(20)).toBe('just now');
    expect(formatSpokenAge(60)).toBe('a minute ago');
    expect(formatSpokenAge(600)).toBe('10 minutes ago');
    expect(formatSpokenAge(7200)).toBe('about 2 hours ago');
    expect(formatSpokenAge(null)).toBeNull();
  });
});

describe('summarizeSessionsNeedingAttention', () => {
  it('ranks blockers first, caps the list and mentions what remains (E5)', () => {
    const permission = deriveSessionBrief(input({
      sessionId: 'a', title: 'Payments', working: true,
      permissionRequests: [{ id: 'p', tool: 'Edit', arguments: { file_path: '/r/pay.ts' } }],
    }));
    const failed = deriveSessionBrief(input({
      sessionId: 'b', title: 'Docs', latestTurnStatus: 'failed', messages: [user('build docs')],
    }));
    const finished = deriveSessionBrief(input({
      sessionId: 'c', title: 'Search', messages: [user('go'), agent('Shipped search.')], lastViewedSeq: 0,
    }));
    const finished2 = deriveSessionBrief(input({
      sessionId: 'd', title: 'Billing', messages: [user('go'), agent('Done.')], lastViewedSeq: 0,
    }));
    const working = deriveSessionBrief(input({ sessionId: 'e', title: 'Infra', working: true }));

    const summary = summarizeSessionsNeedingAttention([working, finished, failed, permission, finished2]);

    expect(summary.counts).toEqual({ needs_you: 1, error: 1, done_unreviewed: 2, working: 1 });
    expect(summary.items.map((item) => item.sessionId)).toEqual(['a', 'b', 'c']);
    expect(summary.remaining).toBe(1);
    expect(summary.spoken).toBe(
      'Payments wants permission to edit pay.ts, Docs hit an error and Search finished. One more needs a look. Want those?',
    );
  });

  it('says nothing needs the user when only working sessions exist', () => {
    const working = deriveSessionBrief(input({ sessionId: 'e', title: 'Infra', working: true }));
    expect(summarizeSessionsNeedingAttention([working]).spoken).toBe('Nothing needs you right now. One session is still working.');
  });
});
