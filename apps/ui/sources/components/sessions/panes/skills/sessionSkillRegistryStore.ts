import * as React from 'react';
import type { SkillRegistryEntryV1, SkillRegistryInfoV1 } from '@happier-dev/protocol';

import {
    fetchSkillRegistryStatus,
    installRegistrySkill,
    submitRegistrySkill,
} from '@/sync/ops/sessionCatalogs';

export type SkillRegistryBusy = 'installing' | 'submitting';

export type SkillRegistryActionResult =
    | Readonly<{ ok: true; version: string; pullRequestUrl?: string }>
    | Readonly<{ ok: false; errorCode: string; error?: string }>;

export type SessionSkillRegistryState = Readonly<{
    /** `unconfigured`: the session's machine has no registry; the tab then shows no registry UI. */
    status: 'loading' | 'ready' | 'unconfigured' | 'error';
    registry?: SkillRegistryInfoV1;
    skillsRoot?: string;
    entries: ReadonlyArray<SkillRegistryEntryV1>;
    errorCode?: string;
    refreshing: boolean;
    busy: Readonly<Record<string, SkillRegistryBusy>>;
}>;

const EMPTY: SessionSkillRegistryState = { status: 'loading', entries: [], refreshing: false, busy: {} };

const states = new Map<string, SessionSkillRegistryState>();
const listeners = new Map<string, Set<() => void>>();
const inflight = new Map<string, Promise<void>>();

function read(sessionId: string): SessionSkillRegistryState {
    return states.get(sessionId) ?? EMPTY;
}

function write(sessionId: string, update: (state: SessionSkillRegistryState) => SessionSkillRegistryState): void {
    states.set(sessionId, update(read(sessionId)));
    listeners.get(sessionId)?.forEach((listener) => listener());
}

function setBusy(sessionId: string, name: string, busy: SkillRegistryBusy | null): void {
    write(sessionId, (state) => {
        const next = { ...state.busy };
        if (busy) next[name] = busy;
        else delete next[name];
        return { ...state, busy: next };
    });
}

export function resetSkillRegistryStoreForTests(): void {
    states.clear();
    listeners.clear();
    inflight.clear();
}

export function refreshSkillRegistry(sessionId: string): Promise<void> {
    const running = inflight.get(sessionId);
    if (running) return running;
    write(sessionId, (state) => ({ ...state, refreshing: true }));
    const task = (async () => {
        try {
            const response = await fetchSkillRegistryStatus(sessionId);
            if (response.ok) {
                write(sessionId, (state) => ({
                    ...state,
                    status: 'ready',
                    registry: response.registry,
                    ...(response.skillsRoot ? { skillsRoot: response.skillsRoot } : {}),
                    entries: response.skills,
                    errorCode: undefined,
                    refreshing: false,
                }));
                return;
            }
            const unconfigured = response.errorCode === 'registry_not_configured' || response.errorCode === 'unsupported';
            write(sessionId, (state) => ({
                ...state,
                // A transient failure keeps the last good listing visible.
                status: unconfigured ? 'unconfigured' : state.status === 'ready' ? 'ready' : 'error',
                errorCode: response.errorCode,
                refreshing: false,
            }));
        } catch (error) {
            // Older daemons do not know the registry methods; treat that like an unconfigured machine.
            const message = error instanceof Error ? error.message : String(error);
            const missingMethod = /method.*not.*(found|available)|RPC_METHOD_NOT/i.test(message);
            write(sessionId, (state) => ({
                ...state,
                status: missingMethod ? 'unconfigured' : state.status === 'ready' ? 'ready' : 'error',
                errorCode: missingMethod ? 'unsupported' : 'request_failed',
                refreshing: false,
            }));
        } finally {
            inflight.delete(sessionId);
        }
    })();
    inflight.set(sessionId, task);
    return task;
}

export async function installSkillFromRegistry(
    sessionId: string,
    name: string,
    options: Readonly<{ overwriteLocalChanges?: boolean; refresh?: boolean }> = {},
): Promise<SkillRegistryActionResult> {
    setBusy(sessionId, name, 'installing');
    try {
        const response = await installRegistrySkill(sessionId, name, options);
        return response.ok
            ? { ok: true, version: response.version }
            : { ok: false, errorCode: response.errorCode, ...(response.error ? { error: response.error } : {}) };
    } catch (error) {
        return { ok: false, errorCode: 'request_failed', error: error instanceof Error ? error.message : String(error) };
    } finally {
        setBusy(sessionId, name, null);
        if (options.refresh !== false) await refreshSkillRegistry(sessionId);
    }
}

/** Updates every skill that has a newer version and no local edits, one at a time. */
export async function updateAllSkillsFromRegistry(sessionId: string): Promise<ReadonlyArray<Readonly<{ name: string; result: SkillRegistryActionResult }>>> {
    const names = read(sessionId).entries
        .filter((entry) => entry.state === 'update_available')
        .map((entry) => entry.name);
    const results: Array<{ name: string; result: SkillRegistryActionResult }> = [];
    for (const name of names) {
        results.push({ name, result: await installSkillFromRegistry(sessionId, name, { refresh: false }) });
    }
    await refreshSkillRegistry(sessionId);
    return results;
}

export async function submitSkillForReview(
    sessionId: string,
    name: string,
    summary: string,
): Promise<SkillRegistryActionResult> {
    setBusy(sessionId, name, 'submitting');
    try {
        const response = await submitRegistrySkill(sessionId, name, summary);
        return response.ok
            ? { ok: true, version: response.version, pullRequestUrl: response.pullRequest.url }
            : { ok: false, errorCode: response.errorCode, ...(response.error ? { error: response.error } : {}) };
    } catch (error) {
        return { ok: false, errorCode: 'request_failed', error: error instanceof Error ? error.message : String(error) };
    } finally {
        setBusy(sessionId, name, null);
        await refreshSkillRegistry(sessionId);
    }
}

/** Registry status for the session's machine, shared by the skill list and every skill detail tab. */
export function useSessionSkillRegistry(sessionId: string): SessionSkillRegistryState & Readonly<{ refresh: () => void }> {
    const subscribe = React.useCallback((listener: () => void) => {
        let set = listeners.get(sessionId);
        if (!set) {
            set = new Set();
            listeners.set(sessionId, set);
        }
        set.add(listener);
        return () => {
            set!.delete(listener);
        };
    }, [sessionId]);
    const state = React.useSyncExternalStore(subscribe, () => read(sessionId), () => read(sessionId));

    React.useEffect(() => {
        if (!states.has(sessionId) || read(sessionId).status === 'error') void refreshSkillRegistry(sessionId);
    }, [sessionId]);

    const refresh = React.useCallback(() => {
        void refreshSkillRegistry(sessionId);
    }, [sessionId]);
    return { ...state, refresh };
}

export function findRegistryEntry(
    entries: ReadonlyArray<SkillRegistryEntryV1>,
    name: string,
): SkillRegistryEntryV1 | undefined {
    return entries.find((entry) => entry.name === name);
}
