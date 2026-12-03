import { storage } from '@/sync/domains/state/storage';
import { resolveActiveLocalVoiceAgentBinding } from '@/voice/context/resolveActiveLocalVoiceAgentBinding';
import { canSpeakLocalVoiceUpdateNow } from '@/voice/local/localVoiceEngine';
import { getSessionBriefForVoiceTool } from '@/voice/tools/actionImpl/sessionBrief';

import { composeVoiceProactiveBriefText } from './voiceProactiveBriefText';
import {
  createVoiceProactiveAnnouncer,
  type VoiceProactiveAnnouncer,
  type VoiceProactiveBrief,
  type VoiceProactiveLevel,
} from './voiceProactiveUpdates';

const PROACTIVE_UPDATE_PREFIX =
  'SYSTEM NOTICE, not from the user. Tell the user the following in one or two short spoken sentences, in your own words. Do not call tools and do not take action until the user answers: ';

function readProactiveLevel(): VoiceProactiveLevel {
  const voice = (storage.getState().settings as { voice?: Record<string, any> }).voice;
  if (voice?.providerId !== 'local_conversation') return 'off';
  const local = voice.adapters?.local_conversation;
  if (local?.conversationMode !== 'agent') return 'off';
  const level = local.agent?.proactivity;
  return level === 'off' || level === 'all' ? level : 'needs_you_and_errors';
}

async function readBrief(sessionId: string): Promise<VoiceProactiveBrief | null> {
  const brief = await getSessionBriefForVoiceTool({ sessionId });
  if (!brief.ok) return null;
  return {
    sessionId: brief.sessionId,
    title: brief.title,
    state: brief.state,
    spoken: composeVoiceProactiveBriefText(brief),
    signature: [brief.state, brief.pendingPermission?.requestId ?? '', brief.lastError ?? '', brief.lastResult ?? ''].join('|'),
  };
}

function speak(text: string): void {
  const binding = resolveActiveLocalVoiceAgentBinding();
  if (!binding) return;
  void binding.sendTextUpdate(`${PROACTIVE_UPDATE_PREFIX}${text}`).catch(() => undefined);
}

function isUserOrAssistantBusy(): boolean {
  return !canSpeakLocalVoiceUpdateNow();
}

let announcer: VoiceProactiveAnnouncer | null = null;

export function notifyVoiceProactiveSessionChanged(sessionId: string): void {
  if (readProactiveLevel() === 'off') return;
  announcer ??= createVoiceProactiveAnnouncer({
    getLevel: readProactiveLevel,
    isBusy: isUserOrAssistantBusy,
    readBrief,
    speak,
  });
  announcer.notifySessionChanged(sessionId);
}

export function resetVoiceProactiveUpdates(): void {
  announcer?.dispose();
  announcer = null;
}
