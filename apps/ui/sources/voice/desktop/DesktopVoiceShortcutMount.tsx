import * as React from 'react';
import { Platform } from 'react-native';

import { isDesktopPetOverlayWindowContext } from '@/components/pets/desktop/runtime/isDesktopPetOverlayWindowContext';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { storage, useLocalSetting, useSetting } from '@/sync/domains/state/storage';
import { invokeTauri, isTauriDesktop, listenTauriEvent } from '@/utils/platform/tauri';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { toggleLocalVoiceTurn } from '@/voice/local/localVoiceEngine';
import { voiceSessionManager } from '@/voice/session/voiceSession';

import { createDesktopVoiceShortcutController } from './desktopVoiceShortcutController';
import {
  shouldStartDesktopVoiceOnLaunch,
  startDesktopVoice,
  startDesktopVoiceMuted,
  type DesktopVoiceSettings,
} from './desktopVoiceStart';
import { setDesktopVoiceShortcutAccelerator } from './useDesktopVoiceBar';

export const DESKTOP_VOICE_SHORTCUT_COMMAND = 'desktop_set_voice_shortcut_enabled';
export const DESKTOP_VOICE_SHORTCUT_EVENT = 'desktop_voice_shortcut';

export function DesktopVoiceShortcutMount(): React.ReactElement | null {
  if (Platform.OS !== 'web' || !isTauriDesktop() || isDesktopPetOverlayWindowContext()) return null;
  return (
    <>
      <DesktopVoiceShortcutRuntime />
      <DesktopVoiceLaunchStart />
    </>
  );
}

// Once per app launch: ending voice afterwards must not bring it back on the next settings change.
let launchStartDone = false;

/** Brings the voice assistant up with the mic off when Happier opens, for live session updates. */
function DesktopVoiceLaunchStart(): null {
  const voice = useSetting('voice') as DesktopVoiceSettings;
  const voiceFeatureEnabled = useFeatureEnabled('voice');
  const startOnLaunch = useLocalSetting('desktopVoiceStartOnLaunch') === true;
  const accountSettingsLoaded = storage((state) => state.settingsVersion != null);
  const sessionsReady = storage((state) => state.isDataReady === true);
  const shouldStart = shouldStartDesktopVoiceOnLaunch({ voiceFeatureEnabled, accountSettingsLoaded, sessionsReady, startOnLaunch, voice });

  React.useEffect(() => {
    if (!shouldStart || launchStartDone) return;
    launchStartDone = true;
    fireAndForget(startDesktopVoiceMuted(), { tag: 'DesktopVoiceLaunchStart' });
  }, [shouldStart]);

  return null;
}

function DesktopVoiceShortcutRuntime(): null {
  const voice = useSetting('voice') as DesktopVoiceSettings;
  const voiceFeatureEnabled = useFeatureEnabled('voice');
  const enabled = voiceFeatureEnabled && (voice?.providerId ?? 'off') !== 'off';
  const voiceRef = React.useRef(voice);
  voiceRef.current = voice;

  React.useEffect(() => {
    if (!enabled) return;
    const controller = createDesktopVoiceShortcutController({
      getSnapshot: voiceSessionManager.getSnapshot,
      startVoice: () => startDesktopVoice(voiceRef.current),
      toggleLocalTurn: toggleLocalVoiceTurn,
      toggleSession: voiceSessionManager.toggle,
    });
    let active = true;
    const unlisteners: Array<() => void> = [];
    fireAndForget((async () => {
      const stopShortcut = await listenTauriEvent<{ state?: string }>(DESKTOP_VOICE_SHORTCUT_EVENT, (payload) => {
        if (payload?.state === 'pressed') fireAndForget(controller.pressed(), { tag: 'DesktopVoiceShortcut.pressed' });
        else if (payload?.state === 'released') fireAndForget(controller.released(), { tag: 'DesktopVoiceShortcut.released' });
      });
      if (!active) {
        stopShortcut();
        return;
      }
      unlisteners.push(stopShortcut);
      const registration = await invokeTauri<{ accelerator?: string | null; error?: string | null } | null>(
        DESKTOP_VOICE_SHORTCUT_COMMAND,
        { enabled: true },
      );
      if (active) setDesktopVoiceShortcutAccelerator(registration?.error ? null : registration?.accelerator ?? null);
    })(), { tag: 'DesktopVoiceShortcut.enable' });

    return () => {
      active = false;
      for (const stop of unlisteners) stop();
      setDesktopVoiceShortcutAccelerator(null);
      fireAndForget(invokeTauri(DESKTOP_VOICE_SHORTCUT_COMMAND, { enabled: false }), { tag: 'DesktopVoiceShortcut.disable' });
    };
  }, [enabled]);

  return null;
}
