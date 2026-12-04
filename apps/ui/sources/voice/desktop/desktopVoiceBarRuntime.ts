import * as React from 'react';

import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { listenTauriEvent } from '@/utils/platform/tauri';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { toggleLocalVoiceTurn } from '@/voice/local/localVoiceEngine';
import { getVoiceAdapterRegistry } from '@/voice/session/voiceAdapterRegistry';
import { voiceSessionManager } from '@/voice/session/voiceSession';
import { sendVoiceSessionComposerText } from '@/voice/sessionBinding/sendVoiceSessionComposerText';
import { voiceSessionBindingManager } from '@/voice/sessionBinding/voiceSessionBindingRuntime';

import {
  parseDesktopVoiceBarAction,
  runDesktopVoiceBarAction,
  type DesktopVoiceBarActionDeps,
} from './desktopVoiceBarActions';
import { startDesktopVoice, type DesktopVoiceSettings } from './desktopVoiceStart';

export const DESKTOP_VOICE_ACTION_REQUESTED_EVENT = 'desktop_voice_action_requested';

function readVoiceSettings(): DesktopVoiceSettings {
  return (storage.getState().settings as { voice?: DesktopVoiceSettings } | undefined)?.voice ?? null;
}

/** Typed text goes to the voice assistant's conversation, the same route as its chat in Happier. */
async function sendChatText(text: string): ReturnType<DesktopVoiceBarActionDeps['sendChatText']> {
  const providerId = readVoiceSettings()?.providerId ?? 'off';
  const binding = await voiceSessionBindingManager.ensureBound({
    adapterId: providerId,
    controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
    requestedTargetSessionId: null,
  });
  const conversationSessionId = binding?.conversationSessionId ?? null;
  if (!conversationSessionId) return { ok: false, message: t('errors.voiceServiceUnavailable') };
  const sessions = (storage.getState() as { sessions?: Record<string, { metadata?: unknown }> }).sessions ?? {};
  const result = await sendVoiceSessionComposerText({
    conversationSessionId,
    text,
    sessionMetadata: sessions[conversationSessionId]?.metadata,
    getAdapter: (adapterId) => getVoiceAdapterRegistry().get(adapterId),
  });
  if (result.ok) return { ok: true };
  return {
    ok: false,
    message: result.reason === 'send_failed' && result.message ? result.message : t('errors.voiceServiceUnavailable'),
  };
}

function createDesktopVoiceBarActionDeps(): DesktopVoiceBarActionDeps {
  return {
    providerId: readVoiceSettings()?.providerId ?? 'off',
    getSnapshot: voiceSessionManager.getSnapshot,
    startVoice: () => startDesktopVoice(readVoiceSettings()),
    toggleLocalTurn: toggleLocalVoiceTurn,
    stopVoice: () => voiceSessionManager.stop(''),
    interrupt: (sessionId) => voiceSessionManager.interrupt(sessionId),
    sendChatText,
    answerSession: async (sessionId, option) => {
      await sync.submitMessage(sessionId, option, undefined, undefined, { callerSurface: 'message_option' });
    },
  };
}

/** Runs what the floating voice bar asks for; the bar lives in the overlay window, voice lives here. */
export function useDesktopVoiceBarActionRequests(): void {
  React.useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    fireAndForget((async () => {
      const stop = await listenTauriEvent<unknown>(DESKTOP_VOICE_ACTION_REQUESTED_EVENT, (payload) => {
        const action = parseDesktopVoiceBarAction(payload);
        if (!action) return;
        fireAndForget(runDesktopVoiceBarAction(action, createDesktopVoiceBarActionDeps()), {
          tag: `DesktopVoiceBar.${action.kind}`,
        });
      });
      if (active) unlisten = stop;
      else stop();
    })(), { tag: 'DesktopVoiceBar.listen' });
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);
}
