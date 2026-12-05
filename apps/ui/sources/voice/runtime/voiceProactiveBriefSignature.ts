import type { SessionBriefState } from '@/voice/tools/actionImpl/sessionBriefDerivation';

/** Identifies one announceable situation; a new reply or request changes it even when its text repeats. */
export function resolveVoiceProactiveBriefSignature(brief: Readonly<{
  state: SessionBriefState;
  pendingPermission: Readonly<{ requestId: string }> | null;
  lastError: string | null;
  lastResult: string | null;
  options: ReadonlyArray<Readonly<{ label: string }>>;
  latestMessage: Readonly<{ createdAt: number }> | null;
}>): string {
  return JSON.stringify([
    brief.state,
    brief.pendingPermission?.requestId ?? '',
    brief.lastError ?? '',
    brief.lastResult ?? '',
    brief.options.map((option) => option.label),
    brief.latestMessage?.createdAt ?? null,
  ]);
}
