import * as React from 'react';
import type { SessionSkillCatalogItemV1, SessionSkillCatalogReadResponseV1 } from '@happier-dev/protocol';

import { fetchSessionSkillCatalog, readSessionSkillDefinition } from '@/sync/ops/sessionCatalogs';

export type SessionSkillCatalogState = Readonly<{
    /**
     * `loading` only until the first answer. A later refresh keeps the last good listing on screen
     * and reports its own failure through `refreshFailed` instead of blanking the list.
     */
    status: 'loading' | 'ready' | 'unsupported' | 'error';
    skills: ReadonlyArray<SessionSkillCatalogItemV1>;
    refreshing: boolean;
    refreshFailed: boolean;
    refresh: () => void;
}>;

type CachedListing = Readonly<{ status: 'ready' | 'unsupported'; skills: ReadonlyArray<SessionSkillCatalogItemV1> }>;

/** Last good listing per session, so reopening the tab paints immediately and then refreshes. */
const lastListingBySession = new Map<string, CachedListing>();

export function resetSessionSkillCatalogCacheForTests(): void {
    lastListingBySession.clear();
}

export function useSessionSkillCatalog(sessionId: string): SessionSkillCatalogState {
    const cached = lastListingBySession.get(sessionId) ?? null;
    const [listing, setListing] = React.useState<CachedListing | null>(cached);
    const [failed, setFailed] = React.useState(false);
    const [refreshing, setRefreshing] = React.useState(true);
    const [generation, setGeneration] = React.useState(0);

    React.useEffect(() => {
        setListing(lastListingBySession.get(sessionId) ?? null);
    }, [sessionId]);

    React.useEffect(() => {
        let cancelled = false;
        setRefreshing(true);
        void (async () => {
            try {
                const response = await fetchSessionSkillCatalog(sessionId);
                if (cancelled) return;
                const next: CachedListing = response.unsupported === true
                    ? { status: 'unsupported', skills: [] }
                    : { status: 'ready', skills: response.skills };
                lastListingBySession.set(sessionId, next);
                setListing(next);
                setFailed(false);
            } catch {
                if (cancelled) return;
                setFailed(true);
            } finally {
                if (!cancelled) setRefreshing(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [generation, sessionId]);

    const refresh = React.useCallback(() => setGeneration((value) => value + 1), []);

    if (!listing) {
        return {
            status: failed ? 'error' : 'loading',
            skills: [],
            refreshing,
            refreshFailed: false,
            refresh,
        };
    }
    return {
        status: listing.status,
        skills: listing.skills,
        refreshing,
        refreshFailed: failed,
        refresh,
    };
}

export type SessionSkillDefinitionState =
    | Readonly<{ status: 'none' }>
    | Readonly<{ status: 'loading' }>
    | Readonly<{ status: 'ready'; content: string; sizeBytes: number; truncated: boolean }>
    | Readonly<{ status: 'failed'; errorCode: string }>;

/** The definition file a session's listing reported for one skill. `path` absent means there is none. */
export function useSessionSkillDefinition(
    sessionId: string,
    path: string | undefined,
): SessionSkillDefinitionState & Readonly<{ reload: () => void }> {
    const [state, setState] = React.useState<SessionSkillDefinitionState>(path ? { status: 'loading' } : { status: 'none' });
    const [generation, setGeneration] = React.useState(0);

    React.useEffect(() => {
        if (!path) {
            setState({ status: 'none' });
            return;
        }
        let cancelled = false;
        setState({ status: 'loading' });
        void (async () => {
            let response: SessionSkillCatalogReadResponseV1;
            try {
                response = await readSessionSkillDefinition(sessionId, path);
            } catch {
                if (!cancelled) setState({ status: 'failed', errorCode: 'request_failed' });
                return;
            }
            if (cancelled) return;
            if (response.ok) {
                setState({
                    status: 'ready',
                    content: response.skill.content,
                    sizeBytes: response.skill.sizeBytes,
                    truncated: response.skill.truncated,
                });
                return;
            }
            setState({ status: 'failed', errorCode: response.errorCode });
        })();
        return () => {
            cancelled = true;
        };
    }, [generation, path, sessionId]);

    const reload = React.useCallback(() => setGeneration((value) => value + 1), []);
    return { ...state, reload };
}
