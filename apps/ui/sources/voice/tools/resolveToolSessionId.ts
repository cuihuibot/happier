import { storage } from '@/sync/domains/state/storage';
import { useVoiceTargetStore } from '@/voice/runtime/voiceTargetStore';
import { isVoiceConversationSystemSessionMetadata } from '@/voice/sessionBinding/voiceConversationSystemSessionLookup';

function isVoiceConversationSessionId(sessionId: string | null): boolean {
  if (!sessionId) return false;
  const session = (storage.getState() as any)?.sessions?.[sessionId] ?? null;
  return isVoiceConversationSystemSessionMetadata(session?.metadata ?? null);
}

function normalizeSessionId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function resolveToolSessionId(opts: Readonly<{
  explicitSessionId?: unknown;
  currentSessionId?: string | null;
}>): string | null {
  const explicit = normalizeSessionId(opts.explicitSessionId);
  if (explicit) return explicit;

  const current = normalizeSessionId(opts.currentSessionId);
  const usableCurrent = isVoiceConversationSessionId(current) ? null : current;
  if (usableCurrent) return usableCurrent;

  const { scope, primaryActionSessionId, lastFocusedSessionId } = useVoiceTargetStore.getState();
  if (scope === 'global' || current) {
    return [normalizeSessionId(primaryActionSessionId), normalizeSessionId(lastFocusedSessionId)]
      .find((id) => id && !isVoiceConversationSessionId(id)) ?? null;
  }
  return null;
}
