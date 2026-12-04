export const VOICE_HEARD_AS_BLOCK = {
  startTag: '<heard_as>',
  endTag: '</heard_as>',
} as const;

export const VOICE_PHRASE_SEPARATOR = ' ‖ ';

function normalizeForCompare(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Combines the whole-recording transcript with the phrase-by-phrase transcript.
 * The agent gets both only when the phrases add information; the chat shows one clean text.
 */
export function buildVoiceHeardInput(params: Readonly<{ full: string; phrases: readonly string[] }>): {
  agentText: string;
  displayText: string;
} {
  const full = params.full.trim();
  const phrases = params.phrases.map((p) => p.trim()).filter(Boolean);
  const phrasesJoined = phrases.join(' ');
  const fullNorm = normalizeForCompare(full);
  const phrasesNorm = normalizeForCompare(phrasesJoined);

  const displayText = !fullNorm || fullNorm.length < phrasesNorm.length * 0.6 ? phrasesJoined : full;
  if (phrases.length === 0 || phrasesNorm === fullNorm) {
    return { agentText: full || phrasesJoined, displayText };
  }
  return {
    agentText: `<heard><full>${full}</full><phrases>${phrases.join(VOICE_PHRASE_SEPARATOR)}</phrases></heard>`,
    displayText,
  };
}

const NARRATION_START = /^(?:the user|user)\b/i;
const NARRATION_PREFIXES = ['the user', 'user'];

function couldStillBecomeNarration(text: string): boolean {
  const lower = text.toLowerCase();
  return NARRATION_PREFIXES.some((prefix) => prefix.startsWith(lower)) || /^(?:the user|user)$/i.test(text);
}

function splitHeardAs(text: string): { heardAs: string | null; rest: string } {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith(VOICE_HEARD_AS_BLOCK.startTag)) return { heardAs: null, rest: text };
  const end = trimmed.indexOf(VOICE_HEARD_AS_BLOCK.endTag);
  if (end < 0) return { heardAs: null, rest: text };
  return {
    heardAs: trimmed.slice(VOICE_HEARD_AS_BLOCK.startTag.length, end).trim(),
    rest: trimmed.slice(end + VOICE_HEARD_AS_BLOCK.endTag.length),
  };
}

/** Drops leading third-person narration ("The user is…") while never emptying the reply. */
function dropLeadingNarration(text: string): string {
  const trimmed = text.trim();
  if (!NARRATION_START.test(trimmed)) return trimmed;

  const paragraphBreak = trimmed.search(/\n\s*\n/);
  if (paragraphBreak >= 0) {
    const remainder = trimmed.slice(paragraphBreak).trim();
    if (remainder) return dropLeadingNarration(remainder);
  }

  const sentences = trimmed.match(/[^.!?]+(?:[.!?]+["')\]]*|$)\s*/g) ?? [trimmed];
  let index = 0;
  while (index < sentences.length && NARRATION_START.test(sentences[index]!.trim())) index += 1;
  const remainder = sentences.slice(index).join('').trim();
  return remainder || trimmed;
}

export function sanitizeVoiceAssistantReply(text: string): { text: string; heardAs: string | null } {
  const { heardAs, rest } = splitHeardAs(text);
  return { text: dropLeadingNarration(rest), heardAs };
}

/**
 * Streaming counterpart of sanitizeVoiceAssistantReply: holds back the heard_as block and any
 * leading narration paragraph, then passes the rest through untouched.
 */
export function createVoiceReplyStreamFilter(): { push: (delta: string) => string; flush: () => string } {
  let mode: 'lead' | 'pass' = 'lead';
  let held = '';

  const resolveLead = (final: boolean): string => {
    const trimmed = held.trimStart();
    if (!trimmed) return '';

    const startTag = VOICE_HEARD_AS_BLOCK.startTag;
    if (startTag.startsWith(trimmed) && !final) return '';
    if (trimmed.startsWith(startTag)) {
      if (!trimmed.includes(VOICE_HEARD_AS_BLOCK.endTag)) return final ? finish(trimmed) : '';
      held = splitHeardAs(trimmed).rest;
      return resolveLead(final);
    }

    if (NARRATION_START.test(trimmed)) {
      const paragraphBreak = trimmed.search(/\n\s*\n/);
      if (paragraphBreak >= 0) {
        const remainder = trimmed.slice(paragraphBreak).trimStart();
        if (remainder) {
          held = remainder;
          return resolveLead(final);
        }
      }
      return final ? finish(trimmed) : '';
    }
    if (couldStillBecomeNarration(trimmed) && !final) return '';
    return finish(trimmed);
  };

  const finish = (text: string): string => {
    mode = 'pass';
    held = '';
    return NARRATION_START.test(text) ? dropLeadingNarration(text) : text;
  };

  return {
    push(delta) {
      if (mode === 'pass') return delta;
      held += delta;
      return resolveLead(false);
    },
    flush() {
      if (mode === 'pass') return '';
      return resolveLead(true);
    },
  };
}
