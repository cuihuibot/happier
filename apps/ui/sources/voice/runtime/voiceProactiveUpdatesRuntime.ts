import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { resolveActiveLocalVoiceAgentBinding } from '@/voice/context/resolveActiveLocalVoiceAgentBinding';
import { canSpeakLocalVoiceUpdateNow } from '@/voice/local/localVoiceEngine';
import { getLocalVoiceState, subscribeLocalVoiceState } from '@/voice/local/localVoiceState';
import { getSessionBriefForVoiceTool } from '@/voice/tools/actionImpl/sessionBrief';

import { composeVoiceProactiveBriefText } from './voiceProactiveBriefText';
import { resolveVoiceProactiveBriefSignature } from './voiceProactiveBriefSignature';
import { buildVoiceSystemNotice } from './voiceSystemNotice';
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
  await settleWithin(sync.refreshSessionMessages(sessionId), SESSION_LOAD_TIMEOUT_MS);
}

async function readBrief(sessionId: string): Promise<VoiceProactiveBrief | null> {
  await loadSessionForBrief(sessionId);
  const brief = await getSessionBriefForVoiceTool({ sessionId });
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

function speak(text: string): void {
  const binding = resolveActiveLocalVoiceAgentBinding();
  if (!binding) return;
  void binding.sendTextUpdate(buildVoiceSystemNotice(text)).catch(() => undefined);
}

function isUserOrAssistantBusy(): boolean {
  return !canSpeakLocalVoiceUpdateNow();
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
  if (readProactiveLevel() === 'off') return;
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
