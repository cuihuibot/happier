import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { useVoiceTargetStore } from '@/voice/runtime/voiceTargetStore';
import { voiceDiagnostic } from '@/voice/runtime/voiceDiagnostic';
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
  /** Binding the voice conversation needs the synced session list. */
  sessionsReady: boolean;
  startOnLaunch: boolean;
  voice: DesktopVoiceSettings;
}>): boolean {
  if (!params.voiceFeatureEnabled || !params.accountSettingsLoaded || !params.sessionsReady || !params.startOnLaunch) return false;
  return params.voice?.providerId === 'local_conversation' && isGlobalDesktopVoice(params.voice);
}

const LAUNCH_START_ATTEMPTS = 5;
const LAUNCH_START_RETRY_MS = 4_000;

/** Right after launch the server may not be reachable yet; retry until voice connects or the user turned it on. */
export async function startDesktopVoiceMuted(): Promise<void> {
  for (let attempt = 1; attempt <= LAUNCH_START_ATTEMPTS; attempt += 1) {
    if (voiceSessionManager.getSnapshot().status !== 'disconnected') return;
    await voiceSessionManager.startMuted('').catch(() => undefined);
    voiceDiagnostic('launch.startMuted', { attempt, status: voiceSessionManager.getSnapshot().status });
    if (voiceSessionManager.getSnapshot().status !== 'disconnected') return;
    if (attempt < LAUNCH_START_ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, LAUNCH_START_RETRY_MS));
  }
}
