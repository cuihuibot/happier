import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';

const executionRunStart = vi.fn(async () => ({ ok: true, runId: 'run_1' }));
const executionRunList = vi.fn(async () => []);
const executionRunGet = vi.fn(async () => null);
const executionRunSend = vi.fn(async () => ({ ok: true }));
const executionRunStop = vi.fn(async () => ({ ok: true }));
const executionRunAction = vi.fn(async () => ({ ok: true }));
const listAgentBackendsForVoiceTool = vi.fn(async () => ({ items: [] }));
const listAgentModelsForVoiceTool = vi.fn(async () => ({ items: [] }));
const sessionRpcWithServerScopeMock = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({ ok: true }));
const callOrder: string[] = [];
const ensureSessionVisibleForMessageRoute = vi.fn(async (_id: string, _o?: unknown) => { callOrder.push('hydrate'); return { status: 'available' }; });
const patchSessionMetadataWithRetry = vi.fn(async (_sessionId: string, updater: (metadata: any) => any) => {
  updater({ path: '/tmp/project', host: 'localhost' });
});

vi.mock('@/sync/ops/sessionExecutionRuns', () => ({
  sessionExecutionRunStart: executionRunStart,
  sessionExecutionRunList: executionRunList,
  sessionExecutionRunGet: executionRunGet,
  sessionExecutionRunSend: executionRunSend,
  sessionExecutionRunStop: executionRunStop,
  sessionExecutionRunAction: executionRunAction,
}));

vi.mock('@/sync/ops/sessions', () => ({
  forkSession: vi.fn(),
  rollbackSessionConversation: vi.fn(),
  sessionRename: vi.fn(async () => ({ success: true })),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', () => ({
  sessionRpcWithServerScope: sessionRpcWithServerScopeMock,
}));

const sendSessionMessageWithServerScope = vi.fn(async (_a: unknown) => { callOrder.push('send'); return { ok: true }; });
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionSendMessage', () => ({
  sendSessionMessageWithServerScope,
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
  machineRpcWithServerScope: vi.fn(),
}));

vi.mock('@/voice/activity/voiceActivityController', () => ({
  voiceActivityController: { clearSession: vi.fn() },
}));

vi.mock('@/voice/session/voiceSession', () => ({
  voiceSessionManager: { stopSession: vi.fn() },
}));

vi.mock('@/voice/tools/actionImpl/openSession', () => ({
  openSessionForVoiceTool: vi.fn(),
}));

vi.mock('@/voice/tools/actionImpl/spawnSession', () => ({
  spawnSessionForVoiceTool: vi.fn(),
}));

vi.mock('@/voice/tools/actionImpl/spawnSessionPicker', () => ({
  spawnSessionWithPickerForVoiceTool: vi.fn(),
}));

vi.mock('@/voice/tools/actionImpl/sessionTargets', () => ({
  setPrimaryActionSessionId: vi.fn(),
  setTrackedSessionIds: vi.fn(),
}));

vi.mock('@/voice/tools/actionImpl/sessionList', () => ({
  listSessionsForVoiceTool: vi.fn(),
}));

vi.mock('@/voice/tools/actionImpl/sessionActivity', () => ({
  getSessionActivityForVoiceTool: vi.fn(),
}));

vi.mock('@/voice/tools/actionImpl/sessionRecentMessages', () => ({
  getSessionRecentMessagesForVoiceTool: vi.fn(),
}));

vi.mock('@/voice/tools/actionImpl/pathsListRecent', () => ({
  listRecentPathsForVoiceTool: vi.fn(),
}));

vi.mock('@/voice/tools/actionImpl/machinesList', () => ({
  listMachinesForVoiceTool: vi.fn(),
}));

vi.mock('@/voice/tools/actionImpl/serversList', () => ({
  listServersForVoiceTool: vi.fn(),
}));

vi.mock('@/voice/tools/actionImpl/reviewEnginesList', () => ({
  listReviewEnginesForVoiceTool: vi.fn(),
}));

vi.mock('@/voice/tools/actionImpl/agentCatalogList', () => ({
  listAgentBackendsForVoiceTool,
  listAgentModelsForVoiceTool,
}));

vi.mock('@/sync/sync', () => ({
  sync: {
    patchSessionMetadataWithRetry,
    ensureSessionVisibleForMessageRoute,
  },
}));

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
    storage: {
    getState: () => ({
      settings: { actionsSettingsV1: { v: 1, actions: {} } },
      sessions: {
        s1: { id: 's1', metadata: { path: '/tmp/project', host: 'localhost' } },
        s_acp: {
          id: 's_acp',
          metadata: {
            path: '/tmp/project',
            host: 'localhost',
            flavor: 'opencode',
            acpSessionModesV1: {
              v: 1,
              provider: 'opencode',
              updatedAt: 1,
              currentModeId: 'build',
              availableModes: [
                { id: 'build', name: 'Build', description: 'Do the work' },
                { id: 'plan', name: 'Plan', description: 'Think first' },
              ],
            },
          },
        },
        s_codex: {
          id: 's_codex',
          metadata: {
            path: '/tmp/project',
            host: 'localhost',
            flavor: 'codex',
            sessionModesV1: {
              v: 1,
              provider: 'codex',
              updatedAt: 1,
              currentModeId: 'plan',
              availableModes: [
                { id: 'default', name: 'Default', description: 'Standard collaboration mode' },
                { id: 'plan', name: 'Plan', description: 'Think first' },
              ],
            },
          },
        },
      },
    }),
  },
    useSession: vi.fn(),
});
});

await import('./defaultActionExecutor');

describe('createDefaultActionExecutor session.message.send', () => {
  beforeEach(() => {
    callOrder.length = 0;
  });

  it('loads a session that is only known as a list renderable before sending to it', async () => {
    const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
    const executor = createDefaultActionExecutor();

    const result = await executor.execute('session.message.send', { sessionId: 's9', message: 'run the tests' }, { surface: 'voice_tool' });

    expect(result).toMatchObject({ ok: true });
    expect(ensureSessionVisibleForMessageRoute).toHaveBeenCalledWith('s9', undefined);
    expect(callOrder).toEqual(['hydrate', 'send']);
  });
});
