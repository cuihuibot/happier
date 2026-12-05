import type { VoiceSessionSnapshot } from '@/voice/session/types';

export type DesktopVoiceShortcutController = Readonly<{
  pressed: () => Promise<void>;
  released: () => Promise<void>;
}>;

/** A press shorter than this is a tap that toggles the mic; a longer one is hold-to-talk. */
export const DESKTOP_VOICE_SHORTCUT_HOLD_MS = 350;

const LOCAL_TURN_ADAPTERS = new Set(['local_conversation', 'local_direct']);

/**
 * Turns global shortcut key-down/up into voice actions: a tap toggles listening, holding records
 * until release, and pressing while the assistant speaks interrupts it.
 */
export function createDesktopVoiceShortcutController(deps: Readonly<{
  getSnapshot: () => VoiceSessionSnapshot;
  startVoice: () => Promise<void>;
  toggleLocalTurn: (sessionId: string) => Promise<void>;
  toggleSession: (sessionId: string) => Promise<void>;
  now?: () => number;
}>): DesktopVoiceShortcutController {
  const now = deps.now ?? Date.now;
  // Set while the key is down; `opened` means this press opened the mic, so releasing it may send.
  let press: { at: number; opened: boolean; action: Promise<void> } | null = null;

  const runPress = async (): Promise<boolean> => {
    const snap = deps.getSnapshot();
    if (snap.status === 'disconnected' || snap.status === 'error') {
      await deps.startVoice();
      return true;
    }
    const sessionId = snap.sessionId?.trim() ?? '';
    if (snap.status !== 'connected' || !sessionId) return false;
    if (!LOCAL_TURN_ADAPTERS.has(snap.adapterId ?? '')) {
      await deps.toggleSession(sessionId);
      return false;
    }
    if (snap.mode === 'transcribing' || snap.mode === 'thinking') return false;
    await deps.toggleLocalTurn(sessionId);
    return snap.mode !== 'listening';
  };

  return {
    async pressed() {
      if (press) return;
      const at = now();
      const current: { at: number; opened: boolean; action: Promise<void> } = { at, opened: false, action: Promise.resolve() };
      current.action = runPress().then((opened) => { current.opened = opened; }, () => {});
      press = current;
      await current.action;
    },
    async released() {
      const ended = press;
      press = null;
      if (!ended) return;
      await ended.action;
      if (!ended.opened || now() - ended.at < DESKTOP_VOICE_SHORTCUT_HOLD_MS) return;
      const snap = deps.getSnapshot();
      const sessionId = snap.sessionId?.trim() ?? '';
      if (snap.status === 'connected' && snap.mode === 'listening' && sessionId && LOCAL_TURN_ADAPTERS.has(snap.adapterId ?? '')) {
        await deps.toggleLocalTurn(sessionId).catch(() => {});
      }
    },
  };
}
