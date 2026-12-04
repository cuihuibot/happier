import { getCurrentWindow } from '@tauri-apps/api/window';
import * as React from 'react';
import { create } from 'zustand';

import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useLocalSetting, useSetting } from '@/sync/domains/state/storage';
import { isTauriDesktop } from '@/utils/platform/tauri';
import type { VoiceActivityEvent } from '@/voice/activity/voiceActivityEvents';
import { useVoiceActivityStore } from '@/voice/activity/voiceActivityStore';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { useVoiceSessionSnapshot } from '@/voice/session/voiceSession';
import { listSessionsNeedingYouForDesktop } from '@/voice/tools/actionImpl/sessionBrief';

import {
  formatDesktopVoiceShortcut,
  resolveDesktopVoiceBarModel,
  resolveDesktopVoiceBarWindow,
  shouldShowDesktopVoiceBar,
  type DesktopVoiceBarNotification,
  type DesktopVoiceBarModel,
} from './desktopVoiceBarModel';
import { useDesktopVoiceBarStore } from './desktopVoiceBarStore';
import { isGlobalDesktopVoice, type DesktopVoiceSettings } from './desktopVoiceStart';

const EMPTY_EVENTS: ReadonlyArray<VoiceActivityEvent> = [];

const useDesktopVoiceShortcutStore = create<{ accelerator: string | null }>(() => ({ accelerator: null }));

/** Records the registered system shortcut so the bar can show it. */
export function setDesktopVoiceShortcutAccelerator(accelerator: string | null): void {
  useDesktopVoiceShortcutStore.setState({ accelerator });
}

function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent ?? '');
}

function readWindowFocused(): boolean {
  return typeof document === 'undefined' || document.hasFocus();
}

/** The desktop window's own focus events are authoritative; the webview can miss a blur during startup. */
function useNativeWindowFocus(setFocused: (focused: boolean) => void): void {
  React.useEffect(() => {
    if (!isTauriDesktop()) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    const nativeWindow = getCurrentWindow();
    void nativeWindow.isFocused().then((focused) => {
      if (active) setFocused(focused);
    }).catch(() => undefined);
    void nativeWindow.onFocusChanged(({ payload }) => {
      if (active) setFocused(payload);
    }).then((stop) => {
      if (active) unlisten = stop;
      else stop();
    }).catch(() => undefined);
    return () => {
      active = false;
      unlisten?.();
    };
  }, [setFocused]);
}

function useMainWindowFocused(): boolean {
  const [focused, setFocused] = React.useState(readWindowFocused);
  useNativeWindowFocus(setFocused);
  React.useEffect(() => {
    if (typeof window === 'undefined' || isTauriDesktop()) return;
    const update = () => setFocused(readWindowFocused());
    window.addEventListener('focus', update);
    window.addEventListener('blur', update);
    document.addEventListener('visibilitychange', update);
    update();
    return () => {
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  return focused;
}

const NOTIFICATIONS_REFRESH_MS = 2_000;
const NOTIFICATION_MESSAGE_MAX_CHARS = 1_500;
const NOTIFICATION_PREVIEW_MAX_CHARS = 160;
const NOTIFICATION_OPTION_LIMIT = 4;

type NotificationSource = Omit<DesktopVoiceBarNotification, 'unread'>;

function clip(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

function readWaitingSessions(): NotificationSource[] {
  return listSessionsNeedingYouForDesktop({ nowMs: Date.now() }).map(({ brief, hasPendingRequest }) => {
    const state = brief.state === 'error' ? 'error' : 'needs_you';
    const message = (state === 'error'
      ? (brief.lastError ?? brief.latestMessage?.text ?? '')
      : (brief.latestMessage?.text ?? brief.pendingQuestion ?? brief.lastResult ?? '')).trim();
    const options = state === 'error' ? [] : brief.options.map((option) => option.label).slice(0, NOTIFICATION_OPTION_LIMIT);
    const createdAt = brief.latestMessage?.createdAt ?? null;
    return {
      key: `${brief.sessionId}:${createdAt ?? 0}`,
      sessionId: brief.sessionId,
      title: brief.title,
      state,
      preview: clip(message.replace(/\s+/g, ' ').trim(), NOTIFICATION_PREVIEW_MAX_CHARS),
      message: clip(message, NOTIFICATION_MESSAGE_MAX_CHARS),
      options,
      canAnswer: options.length > 0 && !hasPendingRequest,
      createdAt,
    };
  });
}

function sameSources(left: readonly NotificationSource[], right: readonly NotificationSource[]): boolean {
  return left.length === right.length && left.every((item, index) => {
    const other = right[index]!;
    return item.key === other.key
      && item.title === other.title
      && item.state === other.state
      && item.message === other.message
      && item.canAnswer === other.canAnswer
      && item.options.join('\n') === other.options.join('\n');
  });
}

/** Reads loaded session state on a short timer while the bar is up, instead of on every store change. */
function useWaitingSessions(enabled: boolean): readonly NotificationSource[] {
  const [sources, setSources] = React.useState<readonly NotificationSource[]>([]);
  React.useEffect(() => {
    if (!enabled) {
      setSources([]);
      return;
    }
    const refresh = () => {
      const next = readWaitingSessions();
      setSources((current) => (sameSources(current, next) ? current : next));
    };
    refresh();
    const timer = setInterval(refresh, NOTIFICATIONS_REFRESH_MS);
    return () => clearInterval(timer);
  }, [enabled]);
  return sources;
}

function useNotifications(enabled: boolean): readonly DesktopVoiceBarNotification[] {
  const sources = useWaitingSessions(enabled);
  const seenKeys = useDesktopVoiceBarStore((state) => state.seenNotificationKeys);
  const dismissedKeys = useDesktopVoiceBarStore((state) => state.dismissedNotificationKeys);
  return React.useMemo(
    () => sources
      .filter((source) => !dismissedKeys.includes(source.key))
      .map((source) => ({ ...source, unread: !seenKeys.includes(source.key) })),
    [dismissedKeys, seenKeys, sources],
  );
}

export function useDesktopVoiceBar(): Readonly<{
  visible: boolean;
  model: DesktopVoiceBarModel | null;
  window: Readonly<{ width: number; height: number }>;
}> {
  const voice = useSetting('voice') as DesktopVoiceSettings;
  const providerId = voice?.providerId ?? 'off';
  const voiceOn = useFeatureEnabled('voice') && providerId !== 'off';
  const chatAvailable = isGlobalDesktopVoice(voice);
  const showSystemNotices = voice?.ui?.showSystemNotices === true;
  const anchor = useLocalSetting('desktopPetOverlayAnchor') as string | null | undefined;
  const mainWindowFocused = useMainWindowFocused();
  const snapshot = useVoiceSessionSnapshot();
  const eventsSessionId = snapshot.sessionId ?? (chatAvailable ? VOICE_AGENT_GLOBAL_SESSION_ID : null);
  const events = useVoiceActivityStore((state) => (eventsSessionId ? state.eventsBySessionId[eventsSessionId] : undefined) ?? EMPTY_EVENTS);
  const accelerator = useDesktopVoiceShortcutStore((state) => state.accelerator);
  const chatOpen = useDesktopVoiceBarStore((state) => state.chatOpen);
  const chatSending = useDesktopVoiceBarStore((state) => state.chatSending);
  const chatResult = useDesktopVoiceBarStore((state) => state.chatResult);
  const inbox = useDesktopVoiceBarStore((state) => state.inbox);
  const panelHeight = useDesktopVoiceBarStore((state) => state.panelHeight);

  const visible = shouldShowDesktopVoiceBar({ voiceOn, mainWindowFocused });
  React.useEffect(() => {
    if (visible) return;
    useDesktopVoiceBarStore.getState().setChatOpen(false);
    useDesktopVoiceBarStore.getState().setInboxOpen(false);
  }, [visible]);
  const notifications = useNotifications(visible);

  const model = React.useMemo(
    () => (visible
      ? resolveDesktopVoiceBarModel({
        snapshot,
        providerId,
        events,
        shortcutLabel: formatDesktopVoiceShortcut(accelerator, isMacPlatform() ? 'mac' : 'other'),
        chatAvailable,
        chat: { open: chatOpen, sending: chatSending, result: chatResult },
        notifications,
        inbox,
        panelSide: typeof anchor === 'string' && anchor.startsWith('top') ? 'below' : 'above',
        showSystemNotices,
      })
      : null),
    [accelerator, anchor, chatAvailable, chatOpen, chatResult, chatSending, events, inbox, notifications, providerId, showSystemNotices, snapshot, visible],
  );
  const window = React.useMemo(
    () => resolveDesktopVoiceBarWindow({ hasPanel: Boolean(model?.panel), panelHeight }),
    [model?.panel, panelHeight],
  );
  return { visible, model, window };
}
