import type { VoiceActivityEvent } from '@/voice/activity/voiceActivityEvents';
import type { VoiceSessionSnapshot } from '@/voice/session/types';

export type DesktopVoiceBarStatus = 'paused' | 'connecting' | 'listening' | 'transcribing' | 'thinking' | 'speaking';

/** What the floating voice bar shows. Produced in the main window, rendered by the overlay window. */
export type DesktopVoiceBarModel = Readonly<{
  status: DesktopVoiceBarStatus;
  /** What you asked while it thinks, what it says while it speaks. */
  line: string | null;
  shortcutLabel: string | null;
}>;

export const DESKTOP_VOICE_BAR_WINDOW = Object.freeze({ width: 320, height: 56 });

export function resolveDesktopVoiceBarStatus(snapshot: VoiceSessionSnapshot): DesktopVoiceBarStatus {
  if (snapshot.status === 'connecting') return 'connecting';
  if (snapshot.status !== 'connected') return 'paused';
  switch (snapshot.mode) {
    case 'listening':
    case 'transcribing':
    case 'thinking':
    case 'speaking':
      return snapshot.mode;
    default:
      return 'paused';
  }
}

function latestText(events: ReadonlyArray<VoiceActivityEvent>, kind: 'user.text' | 'assistant.text'): string | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.kind === kind) {
      const text = event.text.replace(/\s+/g, ' ').trim();
      if (text) return text;
    }
  }
  return null;
}

export function resolveDesktopVoiceBarModel(params: Readonly<{
  snapshot: VoiceSessionSnapshot;
  events: ReadonlyArray<VoiceActivityEvent>;
  shortcutLabel: string | null;
}>): DesktopVoiceBarModel {
  const status = resolveDesktopVoiceBarStatus(params.snapshot);
  const line = status === 'speaking'
    ? latestText(params.events, 'assistant.text')
    : status === 'thinking'
      ? latestText(params.events, 'user.text')
      : null;
  return { status, line, shortcutLabel: params.shortcutLabel };
}

/** The bar stands in for Happier while it is in the background; in front, the voice panel is visible. */
export function shouldShowDesktopVoiceBar(params: Readonly<{ voiceOn: boolean; mainWindowFocused: boolean }>): boolean {
  return params.voiceOn && !params.mainWindowFocused;
}

const MAC_MODIFIER_SYMBOLS: Readonly<Record<string, string>> = { ctrl: '⌃', control: '⌃', alt: '⌥', option: '⌥', shift: '⇧', super: '⌘', cmd: '⌘', command: '⌘' };

export function formatDesktopVoiceShortcut(accelerator: string | null, platform: 'mac' | 'other'): string | null {
  if (!accelerator) return null;
  if (platform !== 'mac') return accelerator;
  return accelerator
    .split('+')
    .map((part) => MAC_MODIFIER_SYMBOLS[part.trim().toLowerCase()] ?? part.trim())
    .join(' ');
}
