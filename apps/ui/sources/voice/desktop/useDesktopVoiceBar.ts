import { getCurrentWindow } from '@tauri-apps/api/window';
import * as React from 'react';
import { create } from 'zustand';

import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useSetting } from '@/sync/domains/state/storage';
import { isTauriDesktop } from '@/utils/platform/tauri';
import type { VoiceActivityEvent } from '@/voice/activity/voiceActivityEvents';
import { useVoiceActivityStore } from '@/voice/activity/voiceActivityStore';
import { useVoiceSessionSnapshot } from '@/voice/session/voiceSession';

import {
  formatDesktopVoiceShortcut,
  resolveDesktopVoiceBarModel,
  shouldShowDesktopVoiceBar,
  type DesktopVoiceBarModel,
} from './desktopVoiceBarModel';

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

export function useDesktopVoiceBar(): Readonly<{ visible: boolean; model: DesktopVoiceBarModel | null }> {
  const voice = useSetting('voice') as Readonly<{ providerId?: string }> | null | undefined;
  const voiceOn = useFeatureEnabled('voice') && (voice?.providerId ?? 'off') !== 'off';
  const mainWindowFocused = useMainWindowFocused();
  const snapshot = useVoiceSessionSnapshot();
  const events = useVoiceActivityStore((state) => (snapshot.sessionId ? state.eventsBySessionId[snapshot.sessionId] : undefined) ?? EMPTY_EVENTS);
  const accelerator = useDesktopVoiceShortcutStore((state) => state.accelerator);

  const visible = shouldShowDesktopVoiceBar({ voiceOn, mainWindowFocused });
  const model = React.useMemo(
    () => (visible
      ? resolveDesktopVoiceBarModel({
        snapshot,
        events,
        shortcutLabel: formatDesktopVoiceShortcut(accelerator, isMacPlatform() ? 'mac' : 'other'),
      })
      : null),
    [visible, snapshot, events, accelerator],
  );
  return { visible, model };
}
