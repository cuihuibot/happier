import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { useVoiceTargetStore } from '@/voice/runtime/voiceTargetStore';
import { voiceSessionManager } from '@/voice/session/voiceSession';

export type DesktopVoiceSettings = Readonly<{
  providerId?: string;
  adapters?: Readonly<{ local_conversation?: Readonly<{ conversationMode?: string }> }>;
  ui?: Readonly<{ showSystemNotices?: boolean }>;
}> | null | undefined;

/** The voice assistant runs without a session (agent mode or realtime) instead of inside one session. */
export function isGlobalDesktopVoice(voice: DesktopVoiceSettings): boolean {
  const providerId = voice?.providerId ?? 'off';
  return providerId === 'realtime_elevenlabs'
    || (providerId === 'local_conversation' && voice?.adapters?.local_conversation?.conversationMode === 'agent');
}

/** Global voice starts without a session; per-session voice starts on the session last in focus. */
export function resolveDesktopVoiceStartSessionId(voice: DesktopVoiceSettings): string | null {
  if (isGlobalDesktopVoice(voice)) return VOICE_AGENT_GLOBAL_SESSION_ID;
  const target = useVoiceTargetStore.getState();
  return target.primaryActionSessionId ?? target.lastFocusedSessionId ?? null;
}

/** Starts voice from outside the voice panel: the system shortcut or the floating bar. */
export async function startDesktopVoice(voice: DesktopVoiceSettings): Promise<void> {
  const startSessionId = resolveDesktopVoiceStartSessionId(voice);
  if (startSessionId === null) return;
  await voiceSessionManager.toggle(startSessionId === VOICE_AGENT_GLOBAL_SESSION_ID ? '' : startSessionId);
}

/** At launch, the local voice assistant comes up with the mic off so it can report session updates. */
export function shouldStartDesktopVoiceOnLaunch(params: Readonly<{
  voiceFeatureEnabled: boolean;
  accountSettingsLoaded: boolean;
  startOnLaunch: boolean;
  voice: DesktopVoiceSettings;
}>): boolean {
  if (!params.voiceFeatureEnabled || !params.accountSettingsLoaded || !params.startOnLaunch) return false;
  return params.voice?.providerId === 'local_conversation' && isGlobalDesktopVoice(params.voice);
}

export async function startDesktopVoiceMuted(): Promise<void> {
  await voiceSessionManager.startMuted('');
}
