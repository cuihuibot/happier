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
  type DesktopVoiceBarAttention,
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

const ATTENTION_REFRESH_MS = 2_000;
const ATTENTION_MESSAGE_MAX_CHARS = 1_500;
const ATTENTION_OPTION_LIMIT = 4;

function readFirstAttention(collapsedKeys: readonly string[]): DesktopVoiceBarAttention | null {
  for (const { brief, hasPendingRequest } of listSessionsNeedingYouForDesktop({ nowMs: Date.now() })) {
    const key = `${brief.sessionId}:${brief.latestMessage?.createdAt ?? 0}`;
    const message = (brief.latestMessage?.text ?? brief.pendingQuestion ?? brief.lastResult ?? '').trim();
    const options = brief.options.map((option) => option.label).slice(0, ATTENTION_OPTION_LIMIT);
    return {
      key,
      sessionId: brief.sessionId,
      title: brief.title,
      message: message.length > ATTENTION_MESSAGE_MAX_CHARS ? `${message.slice(0, ATTENTION_MESSAGE_MAX_CHARS - 1)}…` : message,
      options,
      canAnswer: options.length > 0 && !hasPendingRequest,
      collapsed: collapsedKeys.includes(key),
    };
  }
  return null;
}

function sameAttention(left: DesktopVoiceBarAttention | null, right: DesktopVoiceBarAttention | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.key === right.key
    && left.title === right.title
    && left.message === right.message
    && left.canAnswer === right.canAnswer
    && left.collapsed === right.collapsed
    && left.options.join('\n') === right.options.join('\n');
}

/** Reads loaded session state on a short timer while the bar is up, instead of on every store change. */
function useWaitingSessionCard(enabled: boolean, collapsedKeys: readonly string[]): DesktopVoiceBarAttention | null {
  const [attention, setAttention] = React.useState<DesktopVoiceBarAttention | null>(null);
  React.useEffect(() => {
    if (!enabled) {
      setAttention(null);
      return;
    }
    const refresh = () => {
      const next = readFirstAttention(collapsedKeys);
      setAttention((current) => (sameAttention(current, next) ? current : next));
    };
    refresh();
    const timer = setInterval(refresh, ATTENTION_REFRESH_MS);
    return () => clearInterval(timer);
  }, [collapsedKeys, enabled]);
  return attention;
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
  const collapsedKeys = useDesktopVoiceBarStore((state) => state.collapsedAttentionKeys);
  const panelHeight = useDesktopVoiceBarStore((state) => state.panelHeight);

  const visible = shouldShowDesktopVoiceBar({ voiceOn, mainWindowFocused });
  React.useEffect(() => {
    if (!visible) useDesktopVoiceBarStore.getState().setChatOpen(false);
  }, [visible]);
  const attention = useWaitingSessionCard(visible, collapsedKeys);

  const model = React.useMemo(
    () => (visible
      ? resolveDesktopVoiceBarModel({
        snapshot,
        providerId,
        events,
        shortcutLabel: formatDesktopVoiceShortcut(accelerator, isMacPlatform() ? 'mac' : 'other'),
        chatAvailable,
        chat: { open: chatOpen, sending: chatSending, result: chatResult },
        attention,
        panelSide: typeof anchor === 'string' && anchor.startsWith('top') ? 'below' : 'above',
        showSystemNotices,
      })
      : null),
    [accelerator, anchor, attention, chatAvailable, chatOpen, chatResult, chatSending, events, providerId, showSystemNotices, snapshot, visible],
  );
  const window = React.useMemo(
    () => resolveDesktopVoiceBarWindow({ hasPanel: Boolean(model?.panel), panelHeight }),
    [model?.panel, panelHeight],
  );
  return { visible, model, window };
}
