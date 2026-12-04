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
export type DesktopVoiceBarNotification = Readonly<{
  /** Session plus its latest message, so a newer reply is a new, unread notification. */
  key: string;
  sessionId: string;
  title: string;
  state: 'needs_you' | 'error';
  /** One line for the list. */
  preview: string;
  /** Markdown for the opened notification. */
  message: string;
  options: readonly string[];
  canAnswer: boolean;
  createdAt: number | null;
  unread: boolean;
}>;

export type DesktopVoiceBarNotifications = Readonly<{
  /** Newest first. */
  items: readonly DesktopVoiceBarNotification[];
  unreadCount: number;
}>;

export type DesktopVoiceBarInboxView = Readonly<{ kind: 'list' }> | Readonly<{ kind: 'notification'; key: string }>;

export type DesktopVoiceBarPanel =
  | Readonly<{
    kind: 'chat';
    messages: readonly DesktopVoiceBarChatMessage[];
    sending: boolean;
    result: DesktopVoiceBarChatResult | null;
  }>
  | Readonly<{ kind: 'inbox'; items: readonly DesktopVoiceBarNotification[] }>
  | Readonly<{ kind: 'notification'; notification: DesktopVoiceBarNotification; position: number; total: number }>;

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
  /** Sessions waiting on you, behind the bar's bell button; they never open by themselves. */
  notifications: DesktopVoiceBarNotifications;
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

function sortNotifications(items: readonly DesktopVoiceBarNotification[]): DesktopVoiceBarNotifications {
  const sorted = [...items].sort((left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0));
  return { items: sorted, unreadCount: sorted.filter((item) => item.unread).length };
}

function resolveInboxPanel(
  items: readonly DesktopVoiceBarNotification[],
  view: DesktopVoiceBarInboxView | null,
): DesktopVoiceBarPanel | null {
  if (!view || items.length === 0) return null;
  if (view.kind === 'notification') {
    const index = items.findIndex((item) => item.key === view.key);
    // An answered session leaves the list; show what is still waiting.
    if (index >= 0) return { kind: 'notification', notification: items[index]!, position: index + 1, total: items.length };
  }
  return { kind: 'inbox', items };
}

export function resolveDesktopVoiceBarModel(params: Readonly<{
  snapshot: VoiceSessionSnapshot;
  providerId: string;
  events: ReadonlyArray<VoiceActivityEvent>;
  shortcutLabel: string | null;
  chatAvailable: boolean;
  chat: Readonly<{ open: boolean; sending: boolean; result: DesktopVoiceBarChatResult | null }>;
  notifications: readonly DesktopVoiceBarNotification[];
  inbox: DesktopVoiceBarInboxView | null;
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
  const notifications = sortNotifications(params.notifications);
  const panel: DesktopVoiceBarPanel | null = params.chatAvailable && params.chat.open
    ? { kind: 'chat', messages: recentChatMessages(events), sending: params.chat.sending, result: params.chat.result }
    : resolveInboxPanel(notifications.items, params.inbox);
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
    notifications,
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
  if (panel?.kind === 'inbox') return { kind: 'inbox', items: parseNotifications(panel.items) };
  const notification = parseNotification(panel?.notification);
  if (panel?.kind !== 'notification' || !notification) return null;
  return {
    kind: 'notification',
    notification,
    position: typeof panel.position === 'number' ? panel.position : 1,
    total: typeof panel.total === 'number' ? panel.total : 1,
  };
}

function parseNotification(value: unknown): DesktopVoiceBarNotification | null {
  const item = readRecord(value);
  if (!item || typeof item.key !== 'string' || typeof item.sessionId !== 'string') return null;
  return {
    key: item.key,
    sessionId: item.sessionId,
    title: readNullableString(item.title) ?? '',
    state: item.state === 'error' ? 'error' : 'needs_you',
    preview: readNullableString(item.preview) ?? '',
    message: readNullableString(item.message) ?? '',
    options: readStrings(item.options),
    canAnswer: item.canAnswer === true,
    createdAt: typeof item.createdAt === 'number' ? item.createdAt : null,
    unread: item.unread === true,
  };
}

function parseNotifications(value: unknown): DesktopVoiceBarNotification[] {
  return (Array.isArray(value) ? value : []).flatMap((item) => {
    const notification = parseNotification(item);
    return notification ? [notification] : [];
  });
}

function parseNotificationSummary(value: unknown): DesktopVoiceBarNotifications {
  const record = readRecord(value);
  const items = parseNotifications(record?.items);
  return { items, unreadCount: typeof record?.unreadCount === 'number' ? record.unreadCount : items.filter((item) => item.unread).length };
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
    notifications: parseNotificationSummary(record.notifications),
    panel: parsePanel(record.panel),
    panelSide: record.panelSide === 'below' ? 'below' : 'above',
  };
}
