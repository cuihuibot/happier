import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { registerSessionRealtimeTranscriptConsumer } from '@/sync/runtime/sessionRealtimeTranscriptConsumers';
import { resolveActiveLocalVoiceAgentBinding } from '@/voice/context/resolveActiveLocalVoiceAgentBinding';
import { canSpeakLocalVoiceUpdateNow } from '@/voice/local/localVoiceEngine';
import { getLocalVoiceState, subscribeLocalVoiceState } from '@/voice/local/localVoiceState';
import { getSessionBriefForVoiceTool } from '@/voice/tools/actionImpl/sessionBrief';
import { VoiceUpdateDeliveryLostError } from '@/voice/agent/voiceAgentErrorGuards';

import { composeVoiceProactiveBriefText } from './voiceProactiveBriefText';
import { resolveVoiceProactiveBriefSignature } from './voiceProactiveBriefSignature';
import { buildVoiceSystemNotice } from './voiceSystemNotice';
import { describeVoiceDiagnosticError, voiceDiagnostic } from './voiceDiagnostic';
import {
  createVoiceProactiveAnnouncer,
  type VoiceProactiveAnnouncer,
  type VoiceProactiveBrief,
  type VoiceProactiveLevel,
} from './voiceProactiveUpdates';

function readProactiveLevel(): VoiceProactiveLevel {
  const voice = (storage.getState().settings as { voice?: Record<string, any> }).voice;
  if (voice?.providerId !== 'local_conversation') return 'off';
  const local = voice.adapters?.local_conversation;
  if (local?.conversationMode !== 'agent') return 'off';
  const level = local.agent?.proactivity;
  return level === 'off' || level === 'all' ? level : 'needs_you_and_errors';
}

/** Generous: announcing is not urgent, and the first load of a long transcript can take several seconds. */
const SESSION_LOAD_TIMEOUT_MS = 20_000;

async function settleWithin(task: Promise<unknown>, ms: number): Promise<void> {
  let cancelTimer = () => {};
  try {
    await Promise.race([
      task.catch(() => undefined),
      new Promise<void>((resolve) => {
        const timer = setTimeout(() => resolve(), ms);
        cancelTimer = () => clearTimeout(timer);
      }),
    ]);
  } finally {
    cancelTimer();
  }
}

/**
 * A session you have not opened is only a list row: load its record, then its newest reply. The voice brief
 * tool waits at most 1.5 s, which is right while the user waits for an answer but too short for a long
 * transcript's first load; the reply and its options would be missing and the update never announced.
 */
async function loadSessionForBrief(sessionId: string): Promise<void> {
  await settleWithin(sync.ensureSessionVisibleForMessageRoute(sessionId, { forceRefresh: true }), SESSION_LOAD_TIMEOUT_MS);
  // Catch-up skips a loaded transcript that nothing is showing, so a session the user opened earlier
  // would keep its old reply until reopened. Reading it for an update makes the announcer its consumer.
  const releaseTranscriptConsumer = registerSessionRealtimeTranscriptConsumer(sessionId);
  try {
    await settleWithin(sync.refreshSessionMessages(sessionId), SESSION_LOAD_TIMEOUT_MS);
  } finally {
    releaseTranscriptConsumer();
  }
}

async function readBrief(sessionId: string): Promise<VoiceProactiveBrief | null> {
  const startedAt = Date.now();
  await loadSessionForBrief(sessionId);
  const brief = await getSessionBriefForVoiceTool({ sessionId });
  voiceDiagnostic('proactive.brief', {
    sessionId,
    ok: brief.ok,
    state: brief.ok ? brief.state : brief.errorCode,
    options: brief.ok ? brief.options.length : undefined,
    ms: Date.now() - startedAt,
  });
  if (!brief.ok) return null;
  return {
    sessionId: brief.sessionId,
    title: brief.title,
    state: brief.state,
    spoken: composeVoiceProactiveBriefText(brief),
    signature: resolveVoiceProactiveBriefSignature(brief),
    changedAt: brief.pendingPermission ? null : (brief.latestMessage?.createdAt ?? null),
  };
}

function speak(text: string): Promise<'delivered' | 'lost'> | undefined {
  const binding = resolveActiveLocalVoiceAgentBinding();
  voiceDiagnostic('proactive.speak', { binding: binding ? binding.operationalSessionId : null });
  if (!binding) return undefined;
  const startedAt = Date.now();
  return binding.sendTextUpdate(buildVoiceSystemNotice(text)).then(
    () => {
      voiceDiagnostic('proactive.sent', { ms: Date.now() - startedAt });
      return 'delivered' as const;
    },
    (error) => {
      const lost = error instanceof VoiceUpdateDeliveryLostError;
      voiceDiagnostic(lost ? 'proactive.lost' : 'proactive.sendFailed', { ms: Date.now() - startedAt, error: describeVoiceDiagnosticError(error) });
      return lost ? ('lost' as const) : ('delivered' as const);
    },
  );
}

let lastBusy: boolean | null = null;

function isUserOrAssistantBusy(): boolean {
  const busy = !canSpeakLocalVoiceUpdateNow();
  if (busy !== lastBusy) {
    lastBusy = busy;
    voiceDiagnostic('proactive.busy', { busy });
  }
  return busy;
}

let announcer: VoiceProactiveAnnouncer | null = null;
let voiceStartedAt: number | null = null;
let voiceStartWatcher: (() => void) | null = null;

/** A local voice call is live while it has a session id; remember when the current one started. */
function watchVoiceCallStart(): void {
  if (voiceStartWatcher) return;
  let previousSessionId = getLocalVoiceState().sessionId;
  if (previousSessionId) voiceStartedAt = Date.now();
  voiceStartWatcher = subscribeLocalVoiceState(() => {
    const sessionId = getLocalVoiceState().sessionId;
    if (sessionId && !previousSessionId) voiceStartedAt = Date.now();
    previousSessionId = sessionId;
  });
}

watchVoiceCallStart();

export function notifyVoiceProactiveSessionChanged(sessionId: string): void {
  const level = readProactiveLevel();
  voiceDiagnostic('proactive.notify', { sessionId, level });
  if (level === 'off') return;
  announcer ??= createVoiceProactiveAnnouncer({
    getLevel: readProactiveLevel,
    isBusy: isUserOrAssistantBusy,
    getVoiceStartedAt: () => voiceStartedAt,
    readBrief,
    speak,
  });
  announcer.notifySessionChanged(sessionId);
}

export function resetVoiceProactiveUpdates(): void {
  announcer?.dispose();
  announcer = null;
}
