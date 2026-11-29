export type VoiceSurfacePrimaryAction = 'stop_read_aloud' | 'send_recording' | 'record' | 'stop' | 'start';

const LOCAL_RECORDING_PROVIDERS = new Set(['local_direct', 'local_conversation']);

/** While a local recording is listening, the primary control sends it; the separate discard control drops it. */
export function resolveVoiceSurfacePrimaryAction(params: Readonly<{
  readingAloud: boolean;
  canStop: boolean;
  providerId: string;
  mode: string;
  sessionId: string | null | undefined;
  status?: string;
  adapterId?: string | null;
}>): VoiceSurfacePrimaryAction {
  if (params.readingAloud) return 'stop_read_aloud';
  if (!params.canStop) return 'start';
  const sessionId = typeof params.sessionId === 'string' ? params.sessionId.trim() : '';
  if (sessionId && params.mode === 'listening' && LOCAL_RECORDING_PROVIDERS.has(params.providerId)) {
    return 'send_recording';
  }
  // Between push-to-talk turns the local voice session stays open; the primary control records the next turn.
  if (
    sessionId
    && params.mode === 'idle'
    && params.status === 'connected'
    && LOCAL_RECORDING_PROVIDERS.has(params.adapterId ?? params.providerId)
  ) {
    return 'record';
  }
  return 'stop';
}
