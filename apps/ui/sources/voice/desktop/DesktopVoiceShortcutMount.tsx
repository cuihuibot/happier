import * as React from 'react';
import { Platform } from 'react-native';

import { isDesktopPetOverlayWindowContext } from '@/components/pets/desktop/runtime/isDesktopPetOverlayWindowContext';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useSetting } from '@/sync/domains/state/storage';
import { invokeTauri, isTauriDesktop, listenTauriEvent } from '@/utils/platform/tauri';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { toggleLocalVoiceTurn } from '@/voice/local/localVoiceEngine';
import { useVoiceTargetStore } from '@/voice/runtime/voiceTargetStore';
import { voiceSessionManager } from '@/voice/session/voiceSession';

import { createDesktopVoiceShortcutController } from './desktopVoiceShortcutController';
import { setDesktopVoiceShortcutAccelerator } from './useDesktopVoiceBar';

export const DESKTOP_VOICE_SHORTCUT_COMMAND = 'desktop_set_voice_shortcut_enabled';
export const DESKTOP_VOICE_SHORTCUT_EVENT = 'desktop_voice_shortcut';
/** Sent by the floating voice bar's mic button; behaves like a shortcut tap. */
export const DESKTOP_VOICE_TOGGLE_REQUESTED_EVENT = 'desktop_voice_toggle_requested';

type VoiceSettings = Readonly<{
  providerId?: string;
  adapters?: Readonly<{ local_conversation?: Readonly<{ conversationMode?: string }> }>;
}> | null | undefined;

/** Global voice starts without a session; per-session voice starts on the session last in focus. */
function resolveShortcutStartSessionId(voice: VoiceSettings): string | null {
  const providerId = voice?.providerId ?? 'off';
  const globalVoice = providerId === 'realtime_elevenlabs'
    || (providerId === 'local_conversation' && voice?.adapters?.local_conversation?.conversationMode === 'agent');
  if (globalVoice) return VOICE_AGENT_GLOBAL_SESSION_ID;
  const target = useVoiceTargetStore.getState();
  return target.primaryActionSessionId ?? target.lastFocusedSessionId ?? null;
}

export function DesktopVoiceShortcutMount(): React.ReactElement | null {
  if (Platform.OS !== 'web' || !isTauriDesktop() || isDesktopPetOverlayWindowContext()) return null;
  return <DesktopVoiceShortcutRuntime />;
}

function DesktopVoiceShortcutRuntime(): null {
  const voice = useSetting('voice') as VoiceSettings;
  const voiceFeatureEnabled = useFeatureEnabled('voice');
  const enabled = voiceFeatureEnabled && (voice?.providerId ?? 'off') !== 'off';
  const voiceRef = React.useRef(voice);
  voiceRef.current = voice;

  React.useEffect(() => {
    if (!enabled) return;
    const controller = createDesktopVoiceShortcutController({
      getSnapshot: voiceSessionManager.getSnapshot,
      startVoice: async () => {
        const startSessionId = resolveShortcutStartSessionId(voiceRef.current);
        if (startSessionId === null) return;
        await voiceSessionManager.toggle(startSessionId === VOICE_AGENT_GLOBAL_SESSION_ID ? '' : startSessionId);
      },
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
      const stopBarToggle = await listenTauriEvent(DESKTOP_VOICE_TOGGLE_REQUESTED_EVENT, () => {
        fireAndForget((async () => {
          await controller.pressed();
          await controller.released();
        })(), { tag: 'DesktopVoiceShortcut.barToggle' });
      });
      if (!active) {
        stopShortcut();
        stopBarToggle();
        return;
      }
      unlisteners.push(stopShortcut, stopBarToggle);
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
