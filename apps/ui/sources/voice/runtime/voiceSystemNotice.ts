const VOICE_SYSTEM_NOTICE_MARKER = 'SYSTEM NOTICE, not from the user.';

const VOICE_SYSTEM_NOTICE_PREFIX =
  `${VOICE_SYSTEM_NOTICE_MARKER} Tell the user the following in one or two short spoken sentences, in your own words. Do not call tools and do not take action until the user answers: `;

/** Instructions plus the update that a voice turn speaks on its own (not something the user said). */
export function buildVoiceSystemNotice(update: string): string {
  return `${VOICE_SYSTEM_NOTICE_PREFIX}${update}`;
}

/** The update a system notice carries, or null when the text is something the user said. */
export function readVoiceSystemNoticeBody(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith(VOICE_SYSTEM_NOTICE_MARKER)) return null;
  if (trimmed.startsWith(VOICE_SYSTEM_NOTICE_PREFIX)) return trimmed.slice(VOICE_SYSTEM_NOTICE_PREFIX.length).trim();
  const separator = trimmed.indexOf(': ');
  return separator >= 0 ? trimmed.slice(separator + 2).trim() : '';
}
