const MAX_OPTIONS = 6;
const MAX_OPTION_CHARS = 140;
const MAX_CONTEXT_CHARS = 400;

function clip(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  return normalized.length > maxChars ? `${normalized.slice(0, maxChars - 1)}…` : normalized;
}

/**
 * Proactive updates forbid tool calls, so a session waiting on a choice must carry its options and context in
 * the notice itself; otherwise the agent only knows how many options there are.
 */
export function composeVoiceProactiveBriefText(brief: Readonly<{
  spoken: string;
  lastResult: string | null;
  options: ReadonlyArray<Readonly<{ label: string; description: string | null }>>;
}>): string {
  const spoken = brief.spoken.trim();
  if (brief.options.length === 0) return spoken;
  const options = brief.options.slice(0, MAX_OPTIONS).map((option) => {
    const label = `"${clip(option.label, MAX_OPTION_CHARS)}"`;
    return option.description ? `${label} (${clip(option.description, MAX_OPTION_CHARS)})` : label;
  });
  const more = brief.options.length - options.length;
  const parts = [spoken];
  if (brief.lastResult) parts.push(`What it said: ${clip(brief.lastResult, MAX_CONTEXT_CHARS)}`);
  parts.push(`The options are ${options.join('; ')}${more > 0 ? `; and ${more} more` : ''}.`);
  parts.push(
    'Say every option by its label. Recommend one only if what the session said makes one clearly better, and say why in a few words. Do not ask the user what the options mean.',
  );
  return parts.join(' ');
}
