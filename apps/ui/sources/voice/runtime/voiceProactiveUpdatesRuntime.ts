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

async function readBrief(sessionId: string): Promise<VoiceProactiveBrief | null> {
  // A session you have not opened is only a list row: load its record and newest reply, as the voice
  // assistant's own session brief does. Otherwise the options it waits on are unknown and the update is
  // not announced until the session is opened.
  const brief = await getSessionBriefForVoiceTool(
    { sessionId },
    {
      ensureSessionHydrated: async (id) => { await sync.ensureSessionVisibleForMessageRoute(id, { forceRefresh: true }); },
      ensureMessagesLoaded: (id) => sync.refreshSessionMessages(id),
    },
  );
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
