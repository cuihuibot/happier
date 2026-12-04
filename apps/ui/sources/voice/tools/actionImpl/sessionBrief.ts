import { isHiddenSystemSession } from '@happier-dev/protocol';

import { readSessionWorkStateFromMetadata } from '@/components/sessions/workState/sessionWorkStatePresentation';
import { readStoredSessionMessages } from '@/sync/domains/messages/readStoredSessionMessages';
import {
  deriveLatestPendingRequestObservedAtFromSession,
  derivePendingRequestFlagsFromSession,
  listPendingRequestListsFromSession,
} from '@/sync/domains/session/pending/listPendingSessionRequests';
import { deriveSessionRuntimePresentationState } from '@/sync/domains/session/attention/deriveSessionRuntimePresentationState';
import { resolveLastViewedSessionSeq } from '@/sync/domains/session/readCursor/resolveLastViewedSessionSeq';
import { storage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useVoiceTargetStore } from '@/voice/runtime/voiceTargetStore';

import {
  deriveSessionBrief,
  summarizeSessionsNeedingAttention,
  type SessionAttentionSummary,
  type SessionBrief,
} from './sessionBriefDerivation';
import { resolveWithin, resolveVoiceUpdatesPrefs, VOICE_MESSAGE_LOAD_TIMEOUT_MS } from './shared';
import { collectVoiceSessionRows, type VoiceSessionRow } from './voiceSessionRows';

export type SessionBriefDeps = Readonly<{
  /** Loads or refreshes the full session record; loaded records outside the active working set can be stale. */
  ensureSessionHydrated?: (sessionId: string) => Promise<void>;
  /** Loads or refreshes the session transcript so the brief includes the newest message. */
  ensureMessagesLoaded?: (sessionId: string) => Promise<void>;
  nowMs?: () => number;
}>;

export type SessionBriefFailure = Readonly<{
  ok: false;
  errorCode: 'session_not_found' | 'session_ambiguous' | 'session_not_specified';
  errorMessage: string;
  candidates?: readonly Readonly<{ sessionId: string; title: string }>[];
}>;

const MAX_HYDRATED_FOR_TRIAGE = 12;

function normalizeTitle(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const SPOKEN_FILLER_WORDS = new Set(['the', 'a', 'an', 'my', 'our', 'that', 'this', 'one', 'session', 'sessions', 'project', 'thing', 'about', 'for', 'on', 'of']);

function tokensOf(value: string): string[] {
  return normalizeTitle(value).split(' ').filter((token) => token.length > 1 && !SPOKEN_FILLER_WORDS.has(token));
}

function rowLabels(row: VoiceSessionRow): string[] {
  return [row.title, row.locationLabel].filter((label): label is string => typeof label === 'string' && label.length > 0);
}

/** Exact, then substring, then token-overlap matching so spoken names like "the auth one" still resolve. */
export function resolveSessionRowsByTitle(rows: readonly VoiceSessionRow[], query: string): readonly VoiceSessionRow[] {
  const normalizedQuery = normalizeTitle(query);
  if (!normalizedQuery) return [];

  const exact = rows.filter((row) => rowLabels(row).some((label) => normalizeTitle(label) === normalizedQuery));
  if (exact.length > 0) return exact;

  const contains = rows.filter((row) => rowLabels(row).some((label) => {
    const normalizedLabel = normalizeTitle(label);
    return normalizedLabel.includes(normalizedQuery) || normalizedQuery.includes(normalizedLabel);
  }));
  if (contains.length > 0) return contains;

  const queryTokens = tokensOf(query);
  if (queryTokens.length === 0) return [];
  let bestScore = 0;
  let best: VoiceSessionRow[] = [];
  for (const row of rows) {
    const labelTokens = new Set(rowLabels(row).flatMap(tokensOf));
    const score = queryTokens.filter((token) => labelTokens.has(token)).length / queryTokens.length;
    if (score > bestScore) {
      bestScore = score;
      best = [row];
    } else if (score === bestScore && score > 0) {
      best.push(row);
    }
  }
  return bestScore >= 0.5 ? best : [];
}

function readSessions(): Record<string, Session> {
  const state = storage.getState() as { sessions?: Record<string, Session> };
  return state.sessions ?? {};
}

function isListedSession(session: Session | undefined): session is Session {
  return Boolean(session) && !session!.archivedAt && !isHiddenSystemSession({ metadata: session!.metadata });
}

function resolveSessionTitle(session: Session, row: VoiceSessionRow | undefined): string {
  return row?.title ?? row?.locationLabel ?? 'That session';
}

function resolveProject(session: Session): string | null {
  const path = typeof session.metadata?.path === 'string' ? session.metadata.path : null;
  return path ? (path.split('/').filter(Boolean).at(-1) ?? null) : null;
}

function buildBriefForSession(
  session: Session,
  row: VoiceSessionRow | undefined,
  nowMs: number,
  display?: Readonly<{ shareFilePaths: boolean }>,
): SessionBrief {
  const state = storage.getState();
  const messagesNewestFirst = readStoredSessionMessages(state, session.id);
  const messages = messagesNewestFirst.slice().sort((left, right) => (left.createdAt ?? 0) - (right.createdAt ?? 0));
  const pendingFlags = derivePendingRequestFlagsFromSession(session);
  const runtime = deriveSessionRuntimePresentationState({
    active: session.active,
    activeAt: session.activeAt,
    presence: session.presence,
    thinking: session.thinking,
    thinkingAt: session.thinkingAt,
    latestTurnStatus: session.latestTurnStatus,
    latestTurnStatusObservedAt: session.latestTurnStatusObservedAt,
    meaningfulActivityAt: session.meaningfulActivityAt,
    hasPendingPermissionRequests: pendingFlags.hasPendingPermissionRequests,
    hasPendingUserActionRequests: pendingFlags.hasPendingUserActionRequests,
    pendingRequestObservedAt: deriveLatestPendingRequestObservedAtFromSession(session),
  }, nowMs);
  const pending = listPendingRequestListsFromSession(session, messages);
  const issue = session.lastRuntimeIssue ?? null;

  return deriveSessionBrief({
    sessionId: session.id,
    title: resolveSessionTitle(session, row),
    project: resolveProject(session),
    working: runtime.working,
    latestTurnStatus: session.latestTurnStatus ?? null,
    runtimeIssueText: issue && session.latestTurnStatus === 'failed' ? (issue.sanitizedPreview ?? issue.code) : null,
    lastViewedSeq: resolveLastViewedSessionSeq(session) ?? null,
    sessionSeq: session.seq,
    messages,
    permissionRequests: pending.permissionRequests,
    userActionRequests: pending.userActionRequests,
    workState: readSessionWorkStateFromMetadata(session.metadata),
    legacyTodos: session.todos ?? null,
    fallbackActivityAtMs: session.meaningfulActivityAt ?? session.updatedAt ?? null,
    shareFilePaths: display?.shareFilePaths ?? resolveVoiceUpdatesPrefs(state.settings).shareFilePaths,
    nowMs,
  });
}

async function ensureHydrated(sessionId: string, deps: SessionBriefDeps): Promise<void> {
  if (!deps.ensureSessionHydrated) return;
  await resolveWithin(deps.ensureSessionHydrated(sessionId), VOICE_MESSAGE_LOAD_TIMEOUT_MS * 2);
}

async function ensureLoaded(sessionId: string, deps: SessionBriefDeps): Promise<void> {
  // A loaded transcript can still be missing the session's newest reply.
  if (!deps.ensureMessagesLoaded) return;
  await resolveWithin(deps.ensureMessagesLoaded(sessionId), VOICE_MESSAGE_LOAD_TIMEOUT_MS);
}

export async function getSessionBriefForVoiceTool(
  params: Readonly<{ sessionId?: string | null; sessionTitle?: string | null; fresh?: boolean }>,
  deps: SessionBriefDeps = {},
): Promise<SessionBrief | SessionBriefFailure> {
  const rows = collectVoiceSessionRows(storage.getState());
  const rowsById = new Map(rows.map((row) => [row.id, row]));

  let sessionId = typeof params.sessionId === 'string' ? params.sessionId.trim() : '';
  const title = typeof params.sessionTitle === 'string' ? params.sessionTitle.trim() : '';
  if (!sessionId && title) {
    const matches = resolveSessionRowsByTitle(rows, title);
    if (matches.length > 1) {
      return {
        ok: false,
        errorCode: 'session_ambiguous',
        errorMessage: `More than one session matches "${title}". Ask which one.`,
        candidates: matches.slice(0, 5).map((row) => ({ sessionId: row.id, title: row.title ?? row.locationLabel ?? row.id })),
      };
    }
    sessionId = matches[0]?.id ?? '';
    if (!sessionId) {
      return { ok: false, errorCode: 'session_not_found', errorMessage: `No session matches "${title}".` };
    }
  }
  if (!sessionId) {
    const target = useVoiceTargetStore.getState();
    sessionId = target.primaryActionSessionId ?? target.lastFocusedSessionId ?? '';
  }
  if (!sessionId) {
    return { ok: false, errorCode: 'session_not_specified', errorMessage: 'No session given and no session is in focus. Ask which one.' };
  }

  await ensureHydrated(sessionId, deps);
  if (!isListedSession(readSessions()[sessionId])) {
    return { ok: false, errorCode: 'session_not_found', errorMessage: 'session_not_found' };
  }
  await ensureLoaded(sessionId, deps);
  const session = readSessions()[sessionId];
  if (!session) return { ok: false, errorCode: 'session_not_found', errorMessage: 'session_not_found' };
  return buildBriefForSession(session, rowsById.get(sessionId), (deps.nowMs ?? Date.now)());
}

export async function listSessionsNeedingAttentionForVoiceTool(
  params: Readonly<{ includeWorking?: boolean; limit?: number }>,
  deps: SessionBriefDeps = {},
): Promise<SessionAttentionSummary> {
  const rows = collectVoiceSessionRows(storage.getState());
  await Promise.all(
    rows.filter((row) => row.active).slice(0, MAX_HYDRATED_FOR_TRIAGE).map((row) => ensureHydrated(row.id, deps)),
  );
  const sessions = readSessions();
  const nowMs = (deps.nowMs ?? Date.now)();
  const briefs: SessionBrief[] = [];
  for (const row of rows) {
    const session = sessions[row.id];
    if (!isListedSession(session) || !session.active) continue;
    briefs.push(buildBriefForSession(session, row, nowMs));
  }
  return summarizeSessionsNeedingAttention(briefs, params);
}

/**
 * Sessions waiting on you, for the floating voice bar. It is shown on your own screen and is not spoken
 * or sent to the voice model, so file paths stay visible. Reads loaded state only; it never fetches.
 */
export function listSessionsNeedingYouForDesktop(params: Readonly<{ nowMs: number }>): readonly Readonly<{
  brief: SessionBrief;
  /** A permission or question request is open; its options are answered in Happier, not by a chat message. */
  hasPendingRequest: boolean;
}>[] {
  const rows = collectVoiceSessionRows(storage.getState());
  const sessions = readSessions();
  const briefs: SessionBrief[] = [];
  for (const row of rows) {
    const session = sessions[row.id];
    if (!isListedSession(session) || !session.active) continue;
    const brief = buildBriefForSession(session, row, params.nowMs, { shareFilePaths: true });
    if (brief.state === 'needs_you' || brief.state === 'error') briefs.push(brief);
  }
  return summarizeSessionsNeedingAttention(briefs, { limit: 10 }).items
    .map((brief) => {
      const flags = derivePendingRequestFlagsFromSession(sessions[brief.sessionId]!);
      return { brief, hasPendingRequest: flags.hasPendingPermissionRequests || flags.hasPendingUserActionRequests };
    });
}
