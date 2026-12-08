import type { SessionBriefState } from '@/voice/tools/actionImpl/sessionBriefDerivation';

export type VoiceProactiveLevel = 'off' | 'needs_you_and_errors' | 'all';

export type VoiceProactiveBrief = Readonly<{
  sessionId: string;
  title: string;
  state: SessionBriefState;
  spoken: string;
  /** Changes whenever the session enters a new announceable situation (e.g. a new permission request). */
  signature: string;
  /** When the session's latest reply arrived; null when the situation has no reply time (e.g. a permission request). */
  changedAt?: number | null;
}>;

export type VoiceProactiveAnnouncerDeps = Readonly<{
  getLevel: () => VoiceProactiveLevel;
  /** True while the user is talking or the assistant is mid-turn; updates wait for the next pause. */
  isBusy: () => boolean;
  readBrief: (sessionId: string) => Promise<VoiceProactiveBrief | null>;
  /** When the voice call started; results from before it are old news. Defaults to the announcer's creation. */
  getVoiceStartedAt?: () => number | null;
  /** Resolves 'lost' when the update never reached the assistant (for example the connection dropped). */
  speak: (text: string) => void | Promise<'delivered' | 'lost'>;
  now?: () => number;
}>;

export type VoiceProactiveAnnouncer = Readonly<{
  notifySessionChanged: (sessionId: string) => void;
  dispose: () => void;
}>;

export const VOICE_PROACTIVE_MIN_INTERVAL_MS = 20_000;
/** Results older than this when updates start are old news: focusing or reloading a session must not re-read them. */
export const VOICE_PROACTIVE_STALE_BEFORE_START_MS = 60_000;
/** A finish can arrive just before the session's working flag clears; re-check it for a while instead of dropping it. */
const SETTLE_RECHECK_MS = 2_000;
const SETTLE_RECHECK_LIMIT = 15;
/** A change can be reported before its new reply has synced; re-check an unchanged session a few times. */
const UNCHANGED_RECHECK_LIMIT = 3;
const BUSY_RETRY_MS = 1_500;
const LOST_DELIVERY_RETRY_MS = 10_000;
const LOST_DELIVERY_MAX_ATTEMPTS = 3;
const MAX_DETAILED_ITEMS = 2;
const MAX_FINISHED_NAMES = 3;

function isAnnounceable(state: SessionBriefState, level: VoiceProactiveLevel): boolean {
  if (level === 'off') return false;
  if (state === 'needs_you' || state === 'error') return true;
  return level === 'all' && state === 'done_unreviewed';
}

function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function composeUtterance(briefs: readonly VoiceProactiveBrief[]): string {
  const urgent = [...briefs.filter((b) => b.state === 'needs_you'), ...briefs.filter((b) => b.state === 'error')];
  const finished = briefs.filter((b) => b.state === 'done_unreviewed');
  const parts: string[] = urgent.slice(0, MAX_DETAILED_ITEMS).map((b) => b.spoken.trim());
  const rest = urgent.length - MAX_DETAILED_ITEMS;
  if (rest > 0) parts.push(rest === 1 ? '1 more session needs you.' : `${rest} more sessions need you.`);
  if (finished.length > 0) {
    const names = finished.slice(0, MAX_FINISHED_NAMES).map((b) => b.title);
    const extra = finished.length - names.length;
    parts.push(`${joinNames(extra > 0 ? [...names, `${extra} more`] : names)} finished.`);
  }
  return parts.join(' ');
}

export function createVoiceProactiveAnnouncer(deps: VoiceProactiveAnnouncerDeps): VoiceProactiveAnnouncer {
  const now = deps.now ?? Date.now;
  const createdAt = now();
  const staleBefore = () => (deps.getVoiceStartedAt?.() ?? createdAt) - VOICE_PROACTIVE_STALE_BEFORE_START_MS;
  const settleChecksBySession = new Map<string, number>();
  const settleTimers = new Set<ReturnType<typeof setTimeout>>();
  const recheckLater = (sessionId: string, limit: number) => {
    const checks = (settleChecksBySession.get(sessionId) ?? 0) + 1;
    if (checks > limit) {
      settleChecksBySession.delete(sessionId);
      return;
    }
    settleChecksBySession.set(sessionId, checks);
    const timer = setTimeout(() => {
      settleTimers.delete(timer);
      if (disposed || !settleChecksBySession.has(sessionId)) return;
      pending.add(sessionId);
      schedule(0);
    }, SETTLE_RECHECK_MS);
    settleTimers.add(timer);
  };
  const pending = new Set<string>();
  const announcedSignatureBySession = new Map<string, string>();
  const deliveryAttemptsBySignature = new Map<string, number>();
  const retryTimers = new Set<ReturnType<typeof setTimeout>>();
  let lastSpokenAt: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let flushing = false;
  let disposed = false;

  const schedule = (delayMs: number) => {
    if (disposed || timer) return;
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, delayMs);
  };

  const flush = async (): Promise<void> => {
    if (disposed || flushing || pending.size === 0) return;
    if (deps.getLevel() === 'off') {
      pending.clear();
      return;
    }
    if (deps.isBusy()) {
      schedule(BUSY_RETRY_MS);
      return;
    }
    if (lastSpokenAt !== null) {
      const wait = VOICE_PROACTIVE_MIN_INTERVAL_MS - (now() - lastSpokenAt);
      if (wait > 0) {
        schedule(wait);
        return;
      }
    }

    flushing = true;
    const ids = [...pending];
    pending.clear();
    try {
      const briefs = (await Promise.all(ids.map((id) => deps.readBrief(id).catch(() => null)))).filter(
        (b): b is VoiceProactiveBrief => b !== null,
      );
      if (disposed) return;
      const level = deps.getLevel();
      const fresh: VoiceProactiveBrief[] = [];
      for (const b of briefs) {
        if (b.state === 'working') recheckLater(b.sessionId, SETTLE_RECHECK_LIMIT);
        if (!isAnnounceable(b.state, level)) {
          if (b.state !== 'working') settleChecksBySession.delete(b.sessionId);
          if (b.state === 'working' || b.state === 'idle') announcedSignatureBySession.delete(b.sessionId);
          continue;
        }
        if (announcedSignatureBySession.get(b.sessionId) === b.signature) {
          recheckLater(b.sessionId, UNCHANGED_RECHECK_LIMIT);
          continue;
        }
        settleChecksBySession.delete(b.sessionId);
        if (typeof b.changedAt === 'number' && b.changedAt < staleBefore()) {
          announcedSignatureBySession.set(b.sessionId, b.signature);
          continue;
        }
        fresh.push(b);
      }
      if (fresh.length === 0) return;
      if (deps.isBusy()) {
        for (const b of fresh) pending.add(b.sessionId);
        schedule(BUSY_RETRY_MS);
        return;
      }
      const delivery = deps.speak(composeUtterance(fresh));
      lastSpokenAt = now();
      for (const b of fresh) announcedSignatureBySession.set(b.sessionId, b.signature);
      if (delivery) trackDelivery(delivery, fresh);
    } finally {
      flushing = false;
      if (!disposed && pending.size > 0) schedule(0);
    }
  };

  function trackDelivery(delivery: Promise<'delivered' | 'lost'>, briefs: readonly VoiceProactiveBrief[]): void {
    void delivery.then((outcome) => {
      if (disposed) return;
      if (outcome !== 'lost') {
        for (const b of briefs) deliveryAttemptsBySignature.delete(`${b.sessionId}\u0000${b.signature}`);
        return;
      }
      let retrying = false;
      for (const b of briefs) {
        if (announcedSignatureBySession.get(b.sessionId) !== b.signature) continue;
        const key = `${b.sessionId}\u0000${b.signature}`;
        const attempts = (deliveryAttemptsBySignature.get(key) ?? 1) + 1;
        if (attempts > LOST_DELIVERY_MAX_ATTEMPTS) {
          deliveryAttemptsBySignature.delete(key);
          continue;
        }
        deliveryAttemptsBySignature.set(key, attempts);
        announcedSignatureBySession.delete(b.sessionId);
        retrying = true;
      }
      if (!retrying) return;
      lastSpokenAt = null;
      const retryTimer = setTimeout(() => {
        retryTimers.delete(retryTimer);
        if (disposed) return;
        for (const b of briefs) {
          if (deliveryAttemptsBySignature.has(`${b.sessionId}\u0000${b.signature}`)) pending.add(b.sessionId);
        }
        schedule(0);
      }, LOST_DELIVERY_RETRY_MS);
      retryTimers.add(retryTimer);
    }, () => {});
  }

  return {
    notifySessionChanged(sessionId) {
      if (disposed || !sessionId) return;
      // A fresh change restarts the settle window.
      settleChecksBySession.delete(sessionId);
      pending.add(sessionId);
      schedule(0);
    },
    dispose() {
      disposed = true;
      pending.clear();
      if (timer) clearTimeout(timer);
      timer = null;
      for (const settleTimer of settleTimers) clearTimeout(settleTimer);
      settleTimers.clear();
      for (const retryTimer of retryTimers) clearTimeout(retryTimer);
      retryTimers.clear();
      deliveryAttemptsBySignature.clear();
      settleChecksBySession.clear();
    },
  };
}
