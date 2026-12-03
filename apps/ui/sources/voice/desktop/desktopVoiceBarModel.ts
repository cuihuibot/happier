import type { VoiceActivityEvent } from '@/voice/activity/voiceActivityEvents';
import { resolveVoiceSurfacePrimaryAction } from '@/components/voice/surface/voiceSurfacePrimaryAction';
import type { VoiceSessionSnapshot } from '@/voice/session/types';
import { readVoiceSystemNoticeBody } from '@/voice/runtime/voiceSystemNotice';

export type DesktopVoiceBarStatus =
  | 'paused'
  | 'active'
  | 'connecting'
  | 'listening'
  | 'transcribing'
  | 'thinking'
  | 'speaking'
  | 'error';

/** The voice panel's status dot colours, by theme status name. */
export type DesktopVoiceBarTone = 'connected' | 'connecting' | 'error' | 'default';

export type DesktopVoiceBarPrimaryAction = 'start' | 'record' | 'send_recording' | 'stop';

export type DesktopVoiceBarChatMessage = Readonly<{ id: string; role: 'user' | 'assistant'; text: string }>;

export type DesktopVoiceBarChatResult = Readonly<{ requestId: string; ok: boolean; error: string | null }>;

/** A session waiting on you: one click on an option answers it, as in the transcript. */
export type DesktopVoiceBarAttention = Readonly<{
  /** Session plus its latest message, so a closed card returns when the session says something new. */
  key: string;
  sessionId: string;
  title: string;
  message: string;
  options: readonly string[];
  canAnswer: boolean;
  /** Collapsed cards show only their title row. */
  collapsed: boolean;
}>;

export type DesktopVoiceBarPanel =
  | Readonly<{
    kind: 'chat';
    messages: readonly DesktopVoiceBarChatMessage[];
    sending: boolean;
    result: DesktopVoiceBarChatResult | null;
  }>
  | Readonly<{ kind: 'attention'; attention: DesktopVoiceBarAttention }>;

/** What the floating voice bar shows. Produced in the main window, rendered by the overlay window. */
export type DesktopVoiceBarModel = Readonly<{
  status: DesktopVoiceBarStatus;
  /** What you asked while it thinks, what it says while it speaks. */
  line: string | null;
  shortcutLabel: string | null;
  tone: DesktopVoiceBarTone;
  pulsing: boolean;
  listening: boolean;
  speaking: boolean;
  primaryAction: DesktopVoiceBarPrimaryAction;
  canDiscard: boolean;
  canEndVoice: boolean;
  canCancelTurn: boolean;
  chatAvailable: boolean;
  /** The session waiting on you; collapsed it is only the bar's bell button. */
  attention: DesktopVoiceBarAttention | null;
  panel: DesktopVoiceBarPanel | null;
  /** The panel opens away from the screen edge the bar is anchored to. */
  panelSide: 'above' | 'below';
}>;

export const DESKTOP_VOICE_BAR_WINDOW = Object.freeze({ width: 380, height: 56 });
const PANEL_GAP = 8;
/** Used until the overlay reports the panel's measured height. */
const DEFAULT_PANEL_HEIGHT = 240;
const CHAT_MESSAGE_LIMIT = 8;
const CHAT_MESSAGE_MAX_CHARS = 600;

export function resolveDesktopVoiceBarWindow(params: Readonly<{ hasPanel: boolean; panelHeight: number }>): Readonly<{ width: number; height: number }> {
  if (!params.hasPanel) return DESKTOP_VOICE_BAR_WINDOW;
  const panelHeight = params.panelHeight > 0 ? params.panelHeight : DEFAULT_PANEL_HEIGHT;
  return { width: DESKTOP_VOICE_BAR_WINDOW.width, height: DESKTOP_VOICE_BAR_WINDOW.height + PANEL_GAP + panelHeight };
}

export function resolveDesktopVoiceBarStatus(snapshot: VoiceSessionSnapshot): DesktopVoiceBarStatus {
  if (snapshot.status === 'connecting') return 'connecting';
  if (snapshot.status === 'error') return 'error';
  if (snapshot.status !== 'connected') return 'paused';
  switch (snapshot.mode) {
    case 'listening':
    case 'transcribing':
    case 'thinking':
    case 'speaking':
      return snapshot.mode;
    default:
      return 'active';
  }
}

function resolveTone(status: DesktopVoiceBarStatus): DesktopVoiceBarTone {
  switch (status) {
    case 'connecting':
    case 'transcribing':
    case 'thinking':
      return 'connecting';
    case 'error':
      return 'error';
    case 'paused':
      return 'default';
    default:
      return 'connected';
  }
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function latestText(events: ReadonlyArray<VoiceActivityEvent>, kind: 'user.text' | 'assistant.text'): string | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.kind === kind) {
      const text = normalizeText(event.text);
      if (text) return text;
    }
  }
  return null;
}

function recentChatMessages(events: ReadonlyArray<VoiceActivityEvent>): readonly DesktopVoiceBarChatMessage[] {
  const messages: DesktopVoiceBarChatMessage[] = [];
  for (let index = events.length - 1; index >= 0 && messages.length < CHAT_MESSAGE_LIMIT; index -= 1) {
    const event = events[index]!;
    if (event.kind !== 'user.text' && event.kind !== 'assistant.text') continue;
    const text = event.text.trim();
    if (!text) continue;
    messages.unshift({
      id: event.id,
      role: event.kind === 'user.text' ? 'user' : 'assistant',
      text: text.length > CHAT_MESSAGE_MAX_CHARS ? `${text.slice(0, CHAT_MESSAGE_MAX_CHARS - 1)}…` : text,
    });
  }
  return messages;
}

export function resolveDesktopVoiceBarModel(params: Readonly<{
  snapshot: VoiceSessionSnapshot;
  providerId: string;
  events: ReadonlyArray<VoiceActivityEvent>;
  shortcutLabel: string | null;
  chatAvailable: boolean;
  chat: Readonly<{ open: boolean; sending: boolean; result: DesktopVoiceBarChatResult | null }>;
  attention: DesktopVoiceBarAttention | null;
  panelSide: 'above' | 'below';
  showSystemNotices?: boolean;
}>): DesktopVoiceBarModel {
  const { snapshot } = params;
  const events = params.showSystemNotices === true
    ? params.events
    : params.events.filter((event) => event.kind !== 'user.text' || readVoiceSystemNoticeBody(event.text) === null);
  const status = resolveDesktopVoiceBarStatus(snapshot);
  const line = status === 'speaking'
    ? latestText(events, 'assistant.text')
    : status === 'thinking'
      ? latestText(events, 'user.text')
      : null;
  const sessionId = typeof snapshot.sessionId === 'string' ? snapshot.sessionId.trim() : '';
  const canStop = snapshot.canStop && snapshot.status !== 'disconnected';
  const primaryAction = resolveVoiceSurfacePrimaryAction({
    readingAloud: false,
    canStop,
    providerId: params.providerId,
    mode: snapshot.mode,
    sessionId: snapshot.sessionId,
    status: snapshot.status,
    adapterId: snapshot.adapterId,
  }) as DesktopVoiceBarPrimaryAction;
  const connected = snapshot.status === 'connected';
  const panel: DesktopVoiceBarPanel | null = params.chatAvailable && params.chat.open
    ? { kind: 'chat', messages: recentChatMessages(events), sending: params.chat.sending, result: params.chat.result }
    : params.attention && !params.attention.collapsed
      ? { kind: 'attention', attention: params.attention }
      : null;
  return {
    status,
    line,
    shortcutLabel: params.shortcutLabel,
    tone: resolveTone(status),
    pulsing: status === 'connecting' || status === 'transcribing' || status === 'thinking',
    listening: connected && snapshot.mode === 'listening',
    speaking: connected && snapshot.mode === 'speaking',
    primaryAction,
    canDiscard: primaryAction === 'send_recording',
    canEndVoice: primaryAction === 'record',
    canCancelTurn: connected && sessionId.length > 0 && (snapshot.mode === 'thinking' || snapshot.mode === 'speaking'),
    chatAvailable: params.chatAvailable,
    attention: params.attention,
    panel,
    panelSide: params.panelSide,
  };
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

const STATUSES: ReadonlySet<string> = new Set(['paused', 'active', 'connecting', 'listening', 'transcribing', 'thinking', 'speaking', 'error']);
const TONES: ReadonlySet<string> = new Set(['connected', 'connecting', 'error', 'default']);
const PRIMARY_ACTIONS: ReadonlySet<string> = new Set(['start', 'record', 'send_recording', 'stop']);

function readRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function readStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function parsePanel(value: unknown): DesktopVoiceBarPanel | null {
  const panel = readRecord(value);
  if (panel?.kind === 'chat') {
    const messages = (Array.isArray(panel.messages) ? panel.messages : []).flatMap((item): DesktopVoiceBarChatMessage[] => {
      const message = readRecord(item);
      if (!message || typeof message.id !== 'string' || typeof message.text !== 'string') return [];
      return [{ id: message.id, role: message.role === 'user' ? 'user' : 'assistant', text: message.text }];
    });
    const result = readRecord(panel.result);
    return {
      kind: 'chat',
      messages,
      sending: panel.sending === true,
      result: result && typeof result.requestId === 'string'
        ? { requestId: result.requestId, ok: result.ok === true, error: readNullableString(result.error) }
        : null,
    };
  }
  const attention = parseAttention(panel?.attention);
  return panel?.kind === 'attention' && attention ? { kind: 'attention', attention } : null;
}

function parseAttention(value: unknown): DesktopVoiceBarAttention | null {
  const attention = readRecord(value);
  if (!attention || typeof attention.key !== 'string' || typeof attention.sessionId !== 'string') return null;
  return {
    key: attention.key,
    sessionId: attention.sessionId,
    title: readNullableString(attention.title) ?? '',
    message: readNullableString(attention.message) ?? '',
    options: readStrings(attention.options),
    canAnswer: attention.canAnswer === true,
    collapsed: attention.collapsed === true,
  };
}

/** The overlay receives the model as JSON through the native window state. */
export function parseDesktopVoiceBarModel(value: unknown): DesktopVoiceBarModel | null {
  const record = readRecord(value);
  if (!record || typeof record.status !== 'string' || !STATUSES.has(record.status)) return null;
  return {
    status: record.status as DesktopVoiceBarStatus,
    line: readNullableString(record.line),
    shortcutLabel: readNullableString(record.shortcutLabel),
    tone: typeof record.tone === 'string' && TONES.has(record.tone) ? record.tone as DesktopVoiceBarTone : 'default',
    pulsing: record.pulsing === true,
    listening: record.listening === true,
    speaking: record.speaking === true,
    primaryAction: typeof record.primaryAction === 'string' && PRIMARY_ACTIONS.has(record.primaryAction)
      ? record.primaryAction as DesktopVoiceBarPrimaryAction
      : 'start',
    canDiscard: record.canDiscard === true,
    canEndVoice: record.canEndVoice === true,
    canCancelTurn: record.canCancelTurn === true,
    chatAvailable: record.chatAvailable === true,
    attention: parseAttention(record.attention),
    panel: parsePanel(record.panel),
    panelSide: record.panelSide === 'below' ? 'below' : 'above',
  };
}
