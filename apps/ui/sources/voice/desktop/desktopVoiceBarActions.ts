import { resolveVoiceSurfacePrimaryAction } from '@/components/voice/surface/voiceSurfacePrimaryAction';
import type { VoiceSessionSnapshot } from '@/voice/session/types';

import { useDesktopVoiceBarStore } from './desktopVoiceBarStore';

/** What the floating voice bar can ask the main window to do. */
export type DesktopVoiceBarAction =
  | Readonly<{ kind: 'primary' }>
  | Readonly<{ kind: 'discard' }>
  | Readonly<{ kind: 'endVoice' }>
  | Readonly<{ kind: 'cancelTurn' }>
  | Readonly<{ kind: 'setChatOpen'; open: boolean }>
  | Readonly<{ kind: 'sendText'; text: string; requestId: string }>
  | Readonly<{ kind: 'answer'; sessionId: string; option: string }>
  | Readonly<{ kind: 'setInboxOpen'; open: boolean }>
  | Readonly<{ kind: 'openNotification'; key: string }>
  | Readonly<{ kind: 'backToInbox' }>
  | Readonly<{ kind: 'dismissNotification'; key: string }>
  | Readonly<{ kind: 'markAllRead'; keys: readonly string[] }>
  | Readonly<{ kind: 'panelHeight'; height: number }>;

export type DesktopVoiceBarActionDeps = Readonly<{
  providerId: string;
  getSnapshot: () => VoiceSessionSnapshot;
  startVoice: () => Promise<void>;
  toggleLocalTurn: (sessionId: string) => Promise<void>;
  stopVoice: () => Promise<void>;
  interrupt: (sessionId: string) => Promise<void>;
  sendChatText: (text: string) => Promise<Readonly<{ ok: true } | { ok: false; message: string }>>;
  answerSession: (sessionId: string, option: string) => Promise<void>;
}>;

const MAX_MARKED_KEYS = 50;

function readString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** The overlay is another webview; treat what it sends as untrusted input. */
export function parseDesktopVoiceBarAction(payload: unknown): DesktopVoiceBarAction | null {
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;
  switch (record.kind) {
    case 'primary':
    case 'discard':
    case 'endVoice':
    case 'cancelTurn':
      return { kind: record.kind };
    case 'setChatOpen':
      return typeof record.open === 'boolean' ? { kind: 'setChatOpen', open: record.open } : null;
    case 'sendText': {
      const text = readString(record.text);
      const requestId = readString(record.requestId);
      return text !== null && requestId ? { kind: 'sendText', text, requestId } : null;
    }
    case 'answer': {
      const sessionId = readString(record.sessionId);
      const option = readString(record.option);
      return sessionId && option ? { kind: 'answer', sessionId, option } : null;
    }
    case 'setInboxOpen':
      return typeof record.open === 'boolean' ? { kind: 'setInboxOpen', open: record.open } : null;
    case 'openNotification':
    case 'dismissNotification': {
      const key = readString(record.key);
      return key ? { kind: record.kind, key } : null;
    }
    case 'backToInbox':
      return { kind: 'backToInbox' };
    case 'markAllRead':
      return Array.isArray(record.keys)
        ? { kind: 'markAllRead', keys: record.keys.filter((key): key is string => typeof key === 'string' && key.length > 0).slice(0, MAX_MARKED_KEYS) }
        : null;
    case 'panelHeight':
      return typeof record.height === 'number' ? { kind: 'panelHeight', height: record.height } : null;
    default:
      return null;
  }
}

function activeSessionId(snapshot: VoiceSessionSnapshot): string {
  return typeof snapshot.sessionId === 'string' ? snapshot.sessionId.trim() : '';
}

/** Mirrors the voice panel's primary button: send the recording, record the next turn, end, or start. */
async function runPrimary(deps: DesktopVoiceBarActionDeps): Promise<void> {
  const snapshot = deps.getSnapshot();
  const canStop = snapshot.canStop && snapshot.status !== 'disconnected';
  const action = resolveVoiceSurfacePrimaryAction({
    readingAloud: false,
    canStop,
    providerId: deps.providerId,
    mode: snapshot.mode,
    sessionId: snapshot.sessionId,
    status: snapshot.status,
    adapterId: snapshot.adapterId,
  });
  switch (action) {
    case 'send_recording':
    case 'record':
      await deps.toggleLocalTurn(activeSessionId(snapshot));
      return;
    case 'stop':
      await deps.stopVoice();
      return;
    default:
      await deps.startVoice();
  }
}

export async function runDesktopVoiceBarAction(action: DesktopVoiceBarAction, deps: DesktopVoiceBarActionDeps): Promise<void> {
  const store = useDesktopVoiceBarStore.getState();
  switch (action.kind) {
    case 'primary':
      await runPrimary(deps);
      return;
    case 'discard':
    case 'cancelTurn': {
      const sessionId = activeSessionId(deps.getSnapshot());
      if (sessionId) await deps.interrupt(sessionId);
      return;
    }
    case 'endVoice':
      await deps.stopVoice();
      return;
    case 'setChatOpen':
      store.setChatOpen(action.open);
      return;
    case 'sendText': {
      const text = action.text.trim();
      if (!text) return;
      store.startChatSend();
      let result: DesktopVoiceBarChatResultInput;
      try {
        result = await deps.sendChatText(text);
      } catch (error) {
        result = { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
      useDesktopVoiceBarStore.getState().finishChatSend({
        requestId: action.requestId,
        ok: result.ok,
        error: result.ok ? null : result.message,
      });
      return;
    }
    case 'answer':
      await deps.answerSession(action.sessionId, action.option);
      // The answered session starts working and leaves the list; show what still waits.
      if (useDesktopVoiceBarStore.getState().inbox?.kind === 'notification') useDesktopVoiceBarStore.getState().backToInbox();
      return;
    case 'setInboxOpen':
      store.setInboxOpen(action.open);
      return;
    case 'openNotification':
      store.openNotification(action.key);
      return;
    case 'backToInbox':
      store.backToInbox();
      return;
    case 'dismissNotification':
      store.dismissNotification(action.key);
      return;
    case 'markAllRead':
      store.markNotificationsRead(action.keys);
      return;
    case 'panelHeight':
      store.setPanelHeight(action.height);
      return;
  }
}

type DesktopVoiceBarChatResultInput = Awaited<ReturnType<DesktopVoiceBarActionDeps['sendChatText']>>;
