import { describe, expect, it, vi } from 'vitest';

import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';
import { getActionSpec, listVoiceActionBlockSpecs, listVoicePromptHotPathSpecs } from './actionSpecs.js';

function createDeps(overrides: Partial<ActionExecutorDeps> = {}): ActionExecutorDeps {
  return {
    executionRunStart: vi.fn(async () => ({})),
    executionRunList: vi.fn(async () => ({})),
    executionRunGet: vi.fn(async () => ({})),
    executionRunSend: vi.fn(async () => ({})),
    executionRunStop: vi.fn(async () => ({})),
    executionRunAction: vi.fn(async () => ({})),
    executionRunWait: vi.fn(async () => ({})),
    sessionOpen: vi.fn(async () => ({})),
    sessionFork: vi.fn(async () => ({})),
    sessionRollback: vi.fn(async () => ({})),
    sessionSpawnNew: vi.fn(async () => ({})),
    sessionSpawnPicker: vi.fn(async () => ({})),
    pathsListRecent: vi.fn(async () => ({ items: [] })),
    machinesList: vi.fn(async () => ({ items: [] })),
    serversList: vi.fn(async () => ({ items: [] })),
    reviewEnginesList: vi.fn(async () => ({ items: [] })),
    agentsBackendsList: vi.fn(async () => ({ items: [] })),
    agentsModelsList: vi.fn(async () => ({ items: [] })),
    agentsConfigOptionsList: vi.fn(async () => ({ items: [] })),
    agentsSessionModesList: vi.fn(async () => ({ items: [] })),
    sessionsSpawnProfilesList: vi.fn(async () => ({ items: [] })),
    sessionsSpawnConnectedServicesList: vi.fn(async () => ({ items: [] })),
    sessionsSpawnMcpServersPreview: vi.fn(async () => ({ ok: true, builtIn: [], managed: [], detected: [] })),
    sessionSendMessage: vi.fn(async () => ({})),
    sessionPermissionRespond: vi.fn(async () => ({})),
    sessionUserActionAnswer: vi.fn(async () => ({})),
    sessionModeSet: vi.fn(async () => ({})),
    sessionModesList: vi.fn(async () => ({ items: [] })),
    sessionTargetPrimarySet: vi.fn(async () => ({})),
    sessionTargetTrackedSet: vi.fn(async () => ({})),
    sessionList: vi.fn(async () => ({})),
    sessionActivityGet: vi.fn(async () => ({})),
    sessionRecentMessagesGet: vi.fn(async () => ({})),
    resetGlobalVoiceAgent: vi.fn(),
    teleportVoiceAgentToSessionRoot: vi.fn(async () => ({ ok: true })),
    ...overrides,
  };
}

describe('session brief and attention voice actions', () => {
  it('exposes getSessionBrief and getSessionsNeedingAttention as hot-path voice tools', () => {
    const brief = getActionSpec('session.brief.get');
    const attention = getActionSpec('session.attention.list');

    expect(brief.bindings?.voiceClientToolName).toBe('getSessionBrief');
    expect(attention.bindings?.voiceClientToolName).toBe('getSessionsNeedingAttention');
    const hotPathIds = listVoicePromptHotPathSpecs().map((spec) => spec.id);
    expect(hotPathIds).toEqual(expect.arrayContaining(['session.brief.get', 'session.attention.list']));
  });

  it('stops advertising getSessionActivity in voice action blocks', () => {
    const blockIds = listVoiceActionBlockSpecs().map((spec) => spec.id);
    expect(blockIds).not.toContain('session.activity.get');
    expect(getActionSpec('session.activity.get').surfaces.voice_tool).toBe(true);
  });

  it('forwards sessionId, sessionTitle and fresh to the brief dependency', async () => {
    const sessionBriefGet = vi.fn(async () => ({ ok: true, spoken: 'API refactor is still working.' }));
    const executor = createActionExecutor(createDeps({ sessionBriefGet }));

    const res = await executor.execute('session.brief.get', { sessionTitle: 'api refactor', fresh: true });

    expect(res).toEqual({ ok: true, result: { ok: true, spoken: 'API refactor is still working.' } });
    expect(sessionBriefGet).toHaveBeenCalledWith({ sessionTitle: 'api refactor', fresh: true });
  });

  it('allows a brief without a session reference so the primary session can be used', async () => {
    const sessionBriefGet = vi.fn(async () => ({ ok: true }));
    const executor = createActionExecutor(createDeps({ sessionBriefGet }));

    await executor.execute('session.brief.get', {});

    expect(sessionBriefGet).toHaveBeenCalledWith({});
  });

  it('uses the context default session only when no title is given', async () => {
    const sessionBriefGet = vi.fn(async () => ({ ok: true }));
    const executor = createActionExecutor(createDeps({ sessionBriefGet }));

    await executor.execute('session.brief.get', {}, { surface: 'voice_tool', defaultSessionId: 'focused' });
    await executor.execute('session.brief.get', { sessionTitle: 'docs' }, { surface: 'voice_tool', defaultSessionId: 'focused' });

    expect(sessionBriefGet).toHaveBeenNthCalledWith(1, { sessionId: 'focused' });
    expect(sessionBriefGet).toHaveBeenNthCalledWith(2, { sessionTitle: 'docs' });
  });

  it('reports unsupported_action when the host has no brief implementation', async () => {
    const executor = createActionExecutor(createDeps());

    const res = await executor.execute('session.brief.get', { sessionId: 's1' });

    expect(res).toEqual({ ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.brief.get' });
  });

  it('forwards attention list options', async () => {
    const sessionAttentionList = vi.fn(async () => ({ ok: true, items: [] }));
    const executor = createActionExecutor(createDeps({ sessionAttentionList }));

    await executor.execute('session.attention.list', { includeWorking: true, limit: 5 });

    expect(sessionAttentionList).toHaveBeenCalledWith({ includeWorking: true, limit: 5 });
  });
});
