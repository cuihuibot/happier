export type VoiceSurfacePrimaryAction = 'stop_read_aloud' | 'send_recording' | 'stop' | 'start';

const LOCAL_RECORDING_PROVIDERS = new Set(['local_direct', 'local_conversation']);

/** While a local recording is listening, the primary control sends it; the separate discard control drops it. */
export function resolveVoiceSurfacePrimaryAction(params: Readonly<{
  readingAloud: boolean;
  canStop: boolean;
  providerId: string;
  mode: string;
  sessionId: string | null | undefined;
}>): VoiceSurfacePrimaryAction {
  if (params.readingAloud) return 'stop_read_aloud';
  if (!params.canStop) return 'start';
  const sessionId = typeof params.sessionId === 'string' ? params.sessionId.trim() : '';
  if (sessionId && params.mode === 'listening' && LOCAL_RECORDING_PROVIDERS.has(params.providerId)) {
    return 'send_recording';
  }
  return 'stop';
}
