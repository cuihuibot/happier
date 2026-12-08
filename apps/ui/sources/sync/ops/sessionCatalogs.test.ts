import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';

const {
    applySessionsMock,
    machineRpcWithServerScopeMock,
    sessionRpcWithServerScopeMock,
    readMachineControlTargetForSessionMock,
} = vi.hoisted(() => ({
    applySessionsMock: vi.fn(),
    machineRpcWithServerScopeMock: vi.fn(),
    sessionRpcWithServerScopeMock: vi.fn(),
    readMachineControlTargetForSessionMock: vi.fn(),
}));

vi.mock('@/sync/domains/state/storage', () => ({
    storage: {
        getState: () => ({
            sessions: {
                'session-live': {
                    id: 'session-live',
                    active: true,
                    metadata: { path: '/home/coder/live' },
                },
                'session-1': {
                    id: 'session-1',
                    active: false,
                    metadata: {
                        path: '/home/coder/project',
                    },
                },
            },
            applySessions: applySessionsMock,
        }),
    },
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId', () => ({
    resolvePreferredServerIdForSessionId: () => 'server-1',
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (params: unknown) => machineRpcWithServerScopeMock(params),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', () => ({
    sessionRpcWithServerScope: (params: unknown) => sessionRpcWithServerScopeMock(params),
}));

vi.mock('./sessionMachineTarget', () => ({
    readMachineControlTargetForSession: (sessionId: string) => readMachineControlTargetForSessionMock(sessionId),
}));

import { ensureSessionSuggestionCatalogs, fetchSessionSkillCatalog, readSessionSkillDefinition } from './sessionCatalogs';

describe('ensureSessionSuggestionCatalogs', () => {
    beforeEach(() => {
        applySessionsMock.mockReset();
        machineRpcWithServerScopeMock.mockReset();
        sessionRpcWithServerScopeMock.mockReset();
        readMachineControlTargetForSessionMock.mockReset();
    });

    it('uses the machine-visible workspace root for inactive-session catalog discovery', async () => {
        readMachineControlTargetForSessionMock.mockReturnValue({
            machineId: 'machine-1',
            basePath: '/Users/alice/project',
            agentBasePath: '/home/coder/project',
            confidence: 'reachable',
        });
        machineRpcWithServerScopeMock.mockResolvedValue({ skills: [] });

        await ensureSessionSuggestionCatalogs('session-1', { skills: true });

        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith({
            machineId: 'machine-1',
            serverId: 'server-1',
            method: RPC_METHODS.DAEMON_SESSION_SKILL_CATALOG_LIST,
            payload: {
                sessionId: 'session-1',
                cwd: '/Users/alice/project',
            },
        });
        expect(sessionRpcWithServerScopeMock).not.toHaveBeenCalled();
    });
});

describe('session skill review ops', () => {
    beforeEach(() => {
        applySessionsMock.mockReset();
        machineRpcWithServerScopeMock.mockReset();
        sessionRpcWithServerScopeMock.mockReset();
        readMachineControlTargetForSessionMock.mockReset();
        readMachineControlTargetForSessionMock.mockReturnValue({
            machineId: 'machine-1',
            basePath: '/Users/alice/project',
            agentBasePath: '/home/coder/project',
            confidence: 'reachable',
        });
    });

    it('lists and reads through the live session against its own cwd, without caching into metadata', async () => {
        sessionRpcWithServerScopeMock.mockResolvedValueOnce({ skills: [{ name: 'review', origin: 'vendor' }], mentionable: false });
        await expect(fetchSessionSkillCatalog('session-live')).resolves.toEqual(
            expect.objectContaining({ skills: [expect.objectContaining({ name: 'review' })], mentionable: false }),
        );

        sessionRpcWithServerScopeMock.mockResolvedValueOnce({
            ok: true,
            skill: { name: 'review', path: '/p/SKILL.md', content: '# Review', sizeBytes: 8, truncated: false },
        });
        await expect(readSessionSkillDefinition('session-live', '/p/SKILL.md')).resolves.toEqual(expect.objectContaining({ ok: true }));

        expect(sessionRpcWithServerScopeMock.mock.calls.map(([call]) => call)).toEqual([
            { sessionId: 'session-live', serverId: 'server-1', method: SESSION_RPC_METHODS.SESSION_SKILL_CATALOG_LIST, payload: { cwd: '/home/coder/live' } },
            { sessionId: 'session-live', serverId: 'server-1', method: SESSION_RPC_METHODS.SESSION_SKILL_CATALOG_READ, payload: { path: '/p/SKILL.md', cwd: '/home/coder/live' } },
        ]);
        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(applySessionsMock).not.toHaveBeenCalled();
    });

    it('reads an inactive session through the daemon against the same machine-visible cwd it listed', async () => {
        machineRpcWithServerScopeMock.mockResolvedValueOnce({ ok: false, errorCode: 'skill_not_in_catalog' });
        await expect(readSessionSkillDefinition('session-1', '/p/SKILL.md')).resolves.toEqual(
            expect.objectContaining({ ok: false, errorCode: 'skill_not_in_catalog' }),
        );
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith({
            machineId: 'machine-1',
            serverId: 'server-1',
            method: RPC_METHODS.DAEMON_SESSION_SKILL_CATALOG_READ,
            payload: { sessionId: 'session-1', path: '/p/SKILL.md', cwd: '/Users/alice/project' },
        });
    });

    it('throws on a malformed answer so a caller can keep its last good listing', async () => {
        sessionRpcWithServerScopeMock.mockResolvedValueOnce({ skills: 'nope' });
        await expect(fetchSessionSkillCatalog('session-live')).rejects.toThrow('invalid_skill_catalog_response');
    });
});
