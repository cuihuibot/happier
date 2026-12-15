import { AudioModule, RecordingPresets } from 'expo-audio';
import { Platform } from 'react-native';

import { requestMicrophonePermission, showMicrophonePermissionDeniedAlert } from '@/utils/platform/microphonePermissions';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { storage } from '@/sync/domains/state/storage';
import { isRpcMethodNotAvailableError, isRpcMethodNotFoundError, type RpcErrorCarrier } from '@/sync/runtime/rpcErrors';
import { createDeviceSttController } from '@/voice/input/DeviceSttController';
import { createSherpaStreamingSttController } from '@/voice/input/SherpaStreamingSttController';
import { MissingGeminiApiKeyError, MissingSttBaseUrlError, transcribeRecordedAudioWithProvider } from '@/voice/input/transcribeRecordedAudioWithProvider';
import { resolveSttFailureCode } from '@/voice/input/sttRequestError';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { resolveBoundTargetSessionId, supportsDaemonVoiceAgentTargetSession } from '@/voice/agent/voiceAgentRunState';
import { installAutoBargeIn, type BargeInMonitor } from '@/voice/input/autoBargeIn';
import { startBargeInMonitor } from '@/voice/input/bargeInMonitor';
import { setWebPlaybackDucked } from '@/voice/output/webAudioContext';
import { createWebPcmRecorder, isWebPcmRecordingSupported, type WebPcmRecorder } from '@/voice/input/webPcmRecorder';
import { encodeMonoPcm16Wav, normalizePeak } from '@/voice/input/wavEncoding';
import { buildVoiceHeardInput } from '@happier-dev/protocol';
import { findVoiceConversationSessionId } from '@/voice/sessionBinding/voiceConversationSession';
import { voiceAgentSessions } from '@/voice/agent/voiceAgentSessions';
import { speakAssistantText } from '@/voice/output/speakAssistantText';
import { resolveVoiceNetworkTimeoutMs } from '@/voice/runtime/fetchWithTimeout';
import { localVoicePlaybackController as playbackController } from '@/voice/runtime/VoicePlaybackController';
import { voiceActivityController } from '@/voice/activity/voiceActivityController';
import { resetVoiceAgentPersistenceState } from '@/voice/persistence/resetVoiceAgentPersistenceState';
import { appendVoiceConversationAssistantText } from '@/voice/sessionBinding/voiceConversationTranscript';
import {
  resolveVoiceSessionBindingByControlSessionId,
  resolveVoiceSessionBindingByConversationSessionId,
} from '@/voice/sessionBinding/resolveVoiceSessionBinding';

import type { LocalVoiceState, LocalVoiceStatus } from './localVoiceState';
import {
  getLocalVoiceState,
  patchLocalVoiceState,
  resolveLocalVoiceError,
  subscribeLocalVoiceState,
} from './localVoiceState';
import {
  isHandsFreeSttEnabled,
  isVoiceBargeInEnabled,
  resolveHandsFreeTurnEndpointPolicy,
  resolveLocalSttProvider,
  resolveLocalVoiceAdapterSettings,
  shouldCollectPhraseTranscripts,
} from './localVoiceSettings';
import { createPhraseTranscriptCollector, type PhraseTranscriptCollector } from './phraseTranscriptCollector';
import { prepareVoiceTextTurn, sendVoiceTextTurn as sendVoiceTextTurnImpl } from './sendVoiceTextTurn';
import { stopReadAloud } from './readAloudState';
import { isVoiceConnectionDropError, VoiceUpdateDeliveryLostError } from '@/voice/agent/voiceAgentErrorGuards';

export type { LocalVoiceState, LocalVoiceStatus } from './localVoiceState';
export { getLocalVoiceState, useLocalVoiceStatus, subscribeLocalVoiceState } from './localVoiceState';

type LocalVoiceRecorder = Pick<InstanceType<typeof AudioModule.AudioRecorder>, 'prepareToRecordAsync' | 'record' | 'stop' | 'uri'>
  | WebPcmRecorder;

let recorder: LocalVoiceRecorder | null = null;
// Phrase-by-phrase transcripts of the active web recording, a second opinion for the voice agent.
let recorderPhrases: PhraseTranscriptCollector | null = null;
let inFlight: Promise<void> | null = null;
// Input startup can be awaiting native permission/preparation before status becomes recording.
let inputStartup: Promise<void> | null = null;
let inputShutdown: Promise<unknown> | null = null;
// Bumped by every stop so a recorder still opening the mic knows to release it instead of recording.
let inputEpoch = 0;
let activeTurnAbortController: AbortController | null = null;
let activeTurnAbortSessionId: string | null = null;
// Hands-free for recorder-based STT: the web PCM recorder's energy VAD ends the turn.
let webHandsFreeSessionId: string | null = null;
// WebKit leaves raw capture opened just after the echo-cancelled barge-in monitor ~10x quieter while
// the user is talking, so a recorder opened right after an interruption (by the barge-in itself or by
// the interrupted hands-free turn re-arming) captures through voice processing instead.
const BARGE_IN_ECHO_CANCELLED_CAPTURE_MS = 3_000;
let lastBargeInAt = Number.NEGATIVE_INFINITY;
// The barge-in monitor stays open after an interruption so the recording that replaces it can start with
// the words already spoken. Whoever does not take it within the window closes it, so the mic never leaks.
let bargeInHandoff: { monitor: BargeInMonitor; timer: ReturnType<typeof setTimeout> } | null = null;

function releaseBargeInHandoff(): void {
  const handoff = bargeInHandoff;
  if (!handoff) return;
  bargeInHandoff = null;
  clearTimeout(handoff.timer);
  handoff.monitor.stop();
}

function adoptBargeInHandoff(monitor: BargeInMonitor): void {
  releaseBargeInHandoff();
  bargeInHandoff = { monitor, timer: setTimeout(releaseBargeInHandoff, BARGE_IN_ECHO_CANCELLED_CAPTURE_MS) };
}

function takeBargeInHandoffAudio(): Float32Array | null {
  const handoff = bargeInHandoff;
  if (!handoff) return null;
  const audio = handoff.monitor.takeAudio?.() ?? null;
  releaseBargeInHandoff();
  return audio && audio.length > 0 ? audio : null;
}

function clearWebHandsFreeSession(sessionId?: string): void {
  if (!sessionId || webHandsFreeSessionId === sessionId) webHandsFreeSessionId = null;
}

function isWebHandsFreeSession(sessionId: string): boolean {
  return webHandsFreeSessionId === sessionId && isHandsFreeSttEnabled(storage.getState().settings);
}

function onWebHandsFreeEndpoint(sessionId: string): void {
  if (inFlight || !isWebHandsFreeSession(sessionId)) return;
  const state = getLocalVoiceState();
  if (state.status !== 'recording' || state.sessionId !== sessionId) return;
  inFlight = stopAndSendRecordedTurn(sessionId)
    .catch((error) => {
      // Hands-free auto-stop has no awaiting caller; surface the failure on the voice surface.
      patchLocalVoiceState({ status: 'idle', ...resolveLocalVoiceError(error, 'stt_failed') });
    })
    .finally(() => {
      inFlight = null;
    });
}

async function rearmWebHandsFree(sessionId: string): Promise<void> {
  if (!isWebHandsFreeSession(sessionId)) return;
  await startLocalVoiceInput(sessionId, resolveLocalSttProvider(storage.getState().settings as any));
}

/** Hands-free has the mic open but has not heard the user start talking. */
function isWebHandsFreeWaitingForSpeech(): boolean {
  const state = getLocalVoiceState();
  if (inFlight || inputStartup || state.status !== 'recording' || !state.sessionId) return false;
  if (!isWebHandsFreeSession(state.sessionId)) return false;
  return Boolean(recorder && 'heardSpeech' in recorder && !recorder.heardSpeech());
}

/**
 * Listening for an interruption opens the mic. In hands-free mode that is only wanted while the user has
 * the mic on; after they pause it, an update reply must not turn it back on.
 */
function isMicWantedForBargeIn(): boolean {
  if (!isHandsFreeSttEnabled(storage.getState().settings)) return true;
  const { sessionId } = getLocalVoiceState();
  return Boolean(sessionId) && isWebHandsFreeSession(sessionId!);
}

/** True when a session update can be spoken without cutting off the user or the assistant. */
export function canSpeakLocalVoiceUpdateNow(): boolean {
  if (isWebHandsFreeWaitingForSpeech()) return true;
  // Idle between a reply and the hands-free mic reopening is not free: an update spoken then would
  // play into the mic that is about to open.
  if (inFlight || inputStartup) return false;
  const { status } = getLocalVoiceState();
  return status === 'idle' || status === 'error';
}

const deviceSttController = createDeviceSttController({
  setState: patchLocalVoiceState,
  getSettings: () => storage.getState().settings as any,
  canAutoStopTurn: () => !inFlight,
  onAutoStopTurn: (sessionId: string) => {
    if (inFlight) return;
    inFlight = stopDeviceSpeechRecognitionAndSend(sessionId)
      .catch((error) => {
        // Hands-free auto-stop has no awaiting caller; surface the failure on the voice surface.
        patchLocalVoiceState({ status: 'idle', ...resolveLocalVoiceError(error, 'stt_failed') });
      })
      .finally(() => {
        inFlight = null;
      });
  },
});
const sherpaSttController = createSherpaStreamingSttController({
  setState: patchLocalVoiceState,
  getSettings: () => storage.getState().settings as any,
  canAutoStopTurn: () => !inFlight,
  onAutoStopTurn: (sessionId: string) => {
    if (inFlight) return;
    inFlight = stopSherpaSpeechRecognitionAndSend(sessionId).finally(() => {
      inFlight = null;
    });
  },
});

function isUnsupportedVoiceAgentPrewarmError(error: unknown): boolean {
  const carrier: RpcErrorCarrier =
    error && typeof error === 'object'
      ? (error as RpcErrorCarrier)
      : { message: typeof error === 'string' ? error : undefined };
  return isRpcMethodNotAvailableError(carrier) || isRpcMethodNotFoundError(carrier);
}

function isAbortedVoiceTurnError(error: unknown): boolean {
  if (typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError') return true;
  if (error instanceof Error && error.name === 'AbortError') return true;
  return error instanceof Error && error.message === 'turn_aborted';
}

/**
 * Runs one voice turn. Failures never reject: they are surfaced through the local voice error state
 * (rendered by the voice surface) so hands-free loops keep running and fire-and-forget callers do
 * not produce unhandled rejections. A more specific error already recorded by the turn is kept.
 */
async function runVoiceTurnWithSendFailureHandling(
  sessionId: string,
  runner: (signal: AbortSignal) => Promise<void>,
): Promise<void> {
  patchLocalVoiceState({ error: null });
  let signal: AbortSignal | null = null;
  try {
    await runAbortableVoiceTurn(sessionId, (turnSignal) => {
      signal = turnSignal;
      return runner(turnSignal);
    });
  } catch (error) {
    if (isAbortedVoiceTurnError(error) || (signal as AbortSignal | null)?.aborted) {
      return;
    }
    if (getLocalVoiceState().error) {
      return;
    }
    patchLocalVoiceState({ status: 'idle', sessionId, ...resolveLocalVoiceError(error, 'send_failed') });
  }
}

const PHRASE_PAD_SAMPLES = 3_200; // 200 ms of silence on each side so Whisper hears clean word edges

async function transcribePhraseSamples(samples: Float32Array): Promise<string | null> {
  const padded = new Float32Array(samples.length + PHRASE_PAD_SAMPLES * 2);
  padded.set(normalizePeak(samples), PHRASE_PAD_SAMPLES);
  const uri = URL.createObjectURL(new Blob([encodeMonoPcm16Wav(padded, 16_000)], { type: 'audio/wav' }));
  try {
    return await transcribeRecordedAudioWithProvider({ uri, settings: storage.getState().settings as any });
  } finally {
    URL.revokeObjectURL(uri);
  }
}

async function releaseUntrackedRecorder(untracked: LocalVoiceRecorder): Promise<void> {
  if (recorder === untracked) {
    recorder = null;
    recorderPhrases = null;
  }
  await untracked.stop().catch(() => {});
  if (Platform.OS === 'web' && untracked.uri?.startsWith('blob:')) URL.revokeObjectURL(untracked.uri);
}

async function startRecording(sessionId: string): Promise<void> {
  const epoch = inputEpoch;
  const permission = await requestMicrophonePermission();
  if (epoch !== inputEpoch) return;
  if (!permission.granted) {
    showMicrophonePermissionDeniedAlert(permission.canAskAgain, permission.errorName);
    return;
  }

  // Expo's types describe the native module; its web namespace exposes AudioRecorderWeb.
  const audioModule = AudioModule as typeof AudioModule & {
    AudioRecorderWeb?: typeof AudioModule.AudioRecorder;
  };
  const Recorder = audioModule.AudioRecorderWeb ?? audioModule.AudioRecorder;
  const useWebPcm = Platform.OS === 'web' && isWebPcmRecordingSupported();
  const phrases = useWebPcm && shouldCollectPhraseTranscripts(storage.getState().settings)
    ? createPhraseTranscriptCollector(transcribePhraseSamples)
    : null;
  // WKWebView's MediaRecorder garbles WebM/Opus, so web capture records PCM and uploads WAV.
  const nextRecorder: LocalVoiceRecorder = useWebPcm
    ? createWebPcmRecorder({
        ...(webHandsFreeSessionId === sessionId
          ? {
              endpointing: {
                policy: resolveHandsFreeTurnEndpointPolicy(storage.getState().settings),
                onEndpoint: () => onWebHandsFreeEndpoint(sessionId),
              },
            }
          : {}),
        ...(phrases ? { onPhrase: (samples: Float32Array) => phrases.add(samples) } : {}),
        ...(Date.now() - lastBargeInAt < BARGE_IN_ECHO_CANCELLED_CAPTURE_MS ? { echoCancellation: true } : {}),
      })
    : new Recorder(RecordingPresets.HIGH_QUALITY);
  try {
    await nextRecorder.prepareToRecordAsync();
    if (recorder && getLocalVoiceState().status !== 'recording' && getLocalVoiceState().status !== 'transcribing') {
      // The state stopped tracking this recorder (a reply spoke over it), so it only holds the mic now.
      await releaseUntrackedRecorder(recorder);
    }
    // A second recorder would be orphaned by `recorder = nextRecorder` and hold the mic past stop.
    if (epoch !== inputEpoch || recorder) {
      await nextRecorder.stop?.();
      return;
    }
    if ('prependAudio' in nextRecorder) {
      const heard = takeBargeInHandoffAudio();
      if (heard) nextRecorder.prependAudio(heard);
    }
    nextRecorder.record();
    recorder = nextRecorder;
    recorderPhrases = phrases;
    patchLocalVoiceState({ status: 'recording', sessionId, error: null });
  } catch (error) {
    try {
      await nextRecorder.stop?.();
    } catch {
      // best-effort
    }
    recorder = null;
    recorderPhrases = null;
    patchLocalVoiceState({ status: 'idle', sessionId: null, error: 'recording_start_failed' });
    throw error;
  }
}

function isVoiceAgentTargetUnsupported(sessionId: string, config: any): boolean {
  if (config?.conversationMode !== 'agent') return false;
  if ((config?.agent?.backend ?? 'daemon') !== 'daemon') return false;
  const targetSessionId = resolveBoundTargetSessionId(sessionId)
    ?? (sessionId === VOICE_AGENT_GLOBAL_SESSION_ID ? null : sessionId);
  return targetSessionId ? !supportsDaemonVoiceAgentTargetSession(targetSessionId) : false;
}

function prepareLocalVoiceTextTurn(sessionId: string) {
  return prepareVoiceTextTurn({ sessionId, playbackController, voiceAgentSessions });
}

function trackInputShutdown<T>(stopping: Promise<T>): Promise<T> {
  const owned = stopping.finally(() => {
    if (inputShutdown === owned) inputShutdown = null;
  });
  inputShutdown = owned;
  return owned;
}

async function stopAndSendRecordedTurn(sessionId: string): Promise<void> {
  if (!recorder) {
    patchLocalVoiceState({ status: 'idle', sessionId, error: null });
    return;
  }

  const dispatch = prepareLocalVoiceTextTurn(sessionId);
  const phrases = recorderPhrases;
  recorderPhrases = null;
  patchLocalVoiceState({ status: 'transcribing', error: null });
  let uri: string | null = null;
  try {
    await trackInputShutdown(recorder.stop());
    uri = recorder.uri;
  } catch {
    recorder = null;
    patchLocalVoiceState({ status: 'idle', sessionId, error: 'recording_stop_failed' });
    return;
  }
  recorder = null;
  // Started right after stop so the last phrase transcribes alongside the full pass.
  const phraseTexts = phrases ? phrases.results() : Promise.resolve([] as string[]);

  if (!uri) {
    patchLocalVoiceState({ status: 'idle', sessionId, error: null });
    await rearmWebHandsFree(sessionId);
    return;
  }

  const settings = storage.getState().settings as any;
  let text: string | null = null;
  try {
    text = await transcribeRecordedAudioWithProvider({ uri, settings });
  } catch (error) {
    if (error instanceof MissingSttBaseUrlError) {
      patchLocalVoiceState({ status: 'idle', sessionId, error: 'missing_stt_base_url' });
      throw error;
    }
    if (error instanceof MissingGeminiApiKeyError) {
      patchLocalVoiceState({ status: 'idle', sessionId, error: 'missing_stt_api_key' });
      throw error;
    }
    patchLocalVoiceState({ status: 'idle', sessionId, error: resolveSttFailureCode(error) });
    return;
  } finally {
    if (Platform.OS === 'web' && uri.startsWith('blob:')) URL.revokeObjectURL(uri);
  }

  const heard = buildVoiceHeardInput({ full: text ?? '', phrases: await phraseTexts });
  if (!heard.displayText) {
    patchLocalVoiceState({ status: 'idle', sessionId, error: null });
    await rearmWebHandsFree(sessionId);
    return;
  }

  await runVoiceTurnWithSendFailureHandling(sessionId, (signal) =>
    dispatch({
      settings,
      userText: heard.displayText,
      ...(heard.agentText !== heard.displayText ? { agentUserText: heard.agentText } : {}),
      signal,
    }),
  );

  if (!getLocalVoiceState().error) {
    await rearmWebHandsFree(sessionId);
  }
}

async function startLocalVoiceInput(sessionId: string, provider: ReturnType<typeof resolveLocalSttProvider>): Promise<void> {
  stopReadAloud();
  const starting = provider === 'device' ? deviceSttController.start(sessionId)
    : provider === 'local_neural' ? sherpaSttController.start(sessionId) : startRecording(sessionId);
  inputStartup = starting;
  try {
    await starting;
  } finally {
    if (inputStartup === starting) inputStartup = null;
  }
}

async function stopLocalVoiceInput(sessionId: string): Promise<void> {
  inputEpoch += 1;
  releaseBargeInHandoff();
  // Disable endpointing before stopping recognition so discarded input cannot submit or re-arm.
  deviceSttController.clearHandsFreeSession(sessionId);
  sherpaSttController.clearHandsFreeSession(sessionId);
  clearWebHandsFreeSession(sessionId);
  const activeRecorder = recorder;
  recorderPhrases = null;
  const stopRecorder = async () => {
    if (!activeRecorder) return;
    await activeRecorder.stop();
    if (Platform.OS === 'web' && activeRecorder.uri?.startsWith('blob:')) {
      URL.revokeObjectURL(activeRecorder.uri);
    }
    if (recorder === activeRecorder) recorder = null;
  };
  await trackInputShutdown(Promise.all([
    stopRecorder(),
    deviceSttController.stop(sessionId),
    sherpaSttController.stop(sessionId),
  ]));
}

async function stopDeviceSpeechRecognitionAndSend(sessionId: string): Promise<void> {
  const dispatch = prepareLocalVoiceTextTurn(sessionId);
  patchLocalVoiceState({ status: 'transcribing', error: null });

  const text = await trackInputShutdown(deviceSttController.stop(sessionId));
  if (!text) {
    if (deviceSttController.isHandsFreeSession(sessionId) && isHandsFreeSttEnabled(storage.getState().settings)) {
      await startLocalVoiceInput(sessionId, 'device');
      return;
    }
    patchLocalVoiceState({ status: 'idle', sessionId, error: null });
    return;
  }

  const settings = storage.getState().settings as any;
  await runVoiceTurnWithSendFailureHandling(sessionId, (signal) =>
    dispatch({
      settings,
      userText: text,
      signal,
    }),
  );

  if (deviceSttController.isHandsFreeSession(sessionId) && isHandsFreeSttEnabled(storage.getState().settings)) {
    await startLocalVoiceInput(sessionId, 'device');
  }
}

async function stopSherpaSpeechRecognitionAndSend(sessionId: string): Promise<void> {
  const dispatch = prepareLocalVoiceTextTurn(sessionId);
  patchLocalVoiceState({ status: 'transcribing', error: null });

  const text = await trackInputShutdown(sherpaSttController.stop(sessionId));
  if (!text) {
    if (sherpaSttController.isHandsFreeSession(sessionId) && isHandsFreeSttEnabled(storage.getState().settings)) {
      await startLocalVoiceInput(sessionId, 'local_neural');
      return;
    }
    patchLocalVoiceState({ status: 'idle', sessionId, error: null });
    return;
  }

  const settings = storage.getState().settings as any;
  await runVoiceTurnWithSendFailureHandling(sessionId, (signal) =>
    dispatch({
      settings,
      userText: text,
      signal,
    }),
  );

  if (sherpaSttController.isHandsFreeSession(sessionId) && isHandsFreeSttEnabled(storage.getState().settings)) {
    await startLocalVoiceInput(sessionId, 'local_neural');
  }
}

export async function stopLocalVoiceAgent(sessionId: string): Promise<void> {
  deviceSttController.clearHandsFreeSession(sessionId);
  sherpaSttController.clearHandsFreeSession(sessionId);
  clearWebHandsFreeSession(sessionId);
  await voiceAgentSessions.stop(sessionId);
}

export async function resetLocalVoiceAgentPersistence(): Promise<void> {
  await resetVoiceAgentPersistenceState({
    stop: async () => await stopLocalVoiceAgent(VOICE_AGENT_GLOBAL_SESSION_ID),
  });
}

export function isLocalVoiceAgentActive(sessionId: string): boolean {
  if (voiceAgentSessions.isActive(sessionId)) return true;
  // A live call whose agent run is not started yet (failed prewarm, idle release) still receives
  // updates: sending one starts the run instead of dropping the update silently.
  return Boolean(sessionId) && getLocalVoiceState().sessionId === sessionId;
}

export function appendLocalVoiceAgentContextUpdate(sessionId: string, update: string): void {
  voiceAgentSessions.appendContextUpdate(sessionId, update);
}

export function announceLocalVoiceAgentAssistantText(sessionId: string, text: string): void {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return;

  voiceActivityController.appendAssistantText(sessionId, 'local_conversation', trimmed);

  const binding =
    resolveVoiceSessionBindingByControlSessionId({ controlSessionId: sessionId })
    ?? resolveVoiceSessionBindingByConversationSessionId({ conversationSessionId: sessionId })
    ?? null;
  const conversationSessionId = typeof binding?.conversationSessionId === 'string' ? binding.conversationSessionId.trim() : '';
  if (!conversationSessionId) return;

  appendVoiceConversationAssistantText({
    conversationSessionId,
    text: trimmed,
  });
}

export async function sendLocalVoiceAgentTextUpdate(sessionId: string, update: string): Promise<void> {
  const text = update.trim();
  if (!text) return;

  if (!isWebHandsFreeWaitingForSpeech()) {
    await speakLocalVoiceAgentTextUpdate(sessionId, text);
    return;
  }
  // Close the waiting mic so the spoken update is not recorded as the user's next turn, then listen again.
  const listeningSessionId = getLocalVoiceState().sessionId!;
  // Sending can return once the update is queued, before its reply is spoken; follow the reply itself.
  let replyStarted = false;
  const stopWatchingReply = subscribeLocalVoiceState(() => {
    const { status } = getLocalVoiceState();
    if (status === 'sending' || status === 'speaking') replyStarted = true;
  });
  try {
    const pausing = (async () => {
      const waitingRecorder = recorder!;
      recorder = null;
      recorderPhrases = null;
      inputEpoch += 1;
      await trackInputShutdown(waitingRecorder.stop()).catch(() => {});
      if (Platform.OS === 'web' && waitingRecorder.uri?.startsWith('blob:')) URL.revokeObjectURL(waitingRecorder.uri);
      patchLocalVoiceState({ status: 'idle', sessionId: listeningSessionId, error: null });
      await speakLocalVoiceAgentTextUpdate(sessionId, text);
    })();
    const tracked: Promise<void> = pausing.finally(() => {
      if (inFlight === tracked) inFlight = null;
    });
    inFlight = tracked;
    await tracked;

    const { config } = resolveLocalVoiceAdapterSettings(storage.getState().settings as any);
    const replyStartTimeoutMs = resolveVoiceNetworkTimeoutMs(config?.networkTimeoutMs, 15_000);
    if (!(await waitForUpdateReplyToFinish(() => replyStarted, replyStartTimeoutMs))) return;
  } finally {
    stopWatchingReply();
  }
  if (!recorder && !inFlight && !inputStartup) await rearmWebHandsFree(listeningSessionId);
}

/**
 * Resolves true once the update's reply has finished, or when no reply starts within the voice network
 * timeout. Resolves false when voice stops or someone else opens the mic first (a tap or a barge-in).
 */
function waitForUpdateReplyToFinish(replyStarted: () => boolean, replyStartTimeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let unsubscribe: (() => void) | null = null;
    const settle = (value: boolean) => {
      if (settled) return;
      settled = true;
      unsubscribe?.();
      if (timer) clearTimeout(timer);
      resolve(value);
    };
    const check = () => {
      const state = getLocalVoiceState();
      if (!state.sessionId || state.status === 'recording') return settle(false);
      if (replyStarted() && (state.status === 'idle' || state.status === 'error')) settle(state.status === 'idle' && !state.error);
    };
    unsubscribe = subscribeLocalVoiceState(check);
    timer = setTimeout(() => {
      timer = null;
      if (replyStarted()) return;
      const state = getLocalVoiceState();
      settle(Boolean(state.sessionId) && state.status === 'idle');
    }, replyStartTimeoutMs);
    check();
  });
}

async function speakLocalVoiceAgentTextUpdate(sessionId: string, text: string): Promise<void> {
  const settings = storage.getState().settings as any;
  let connectionDrop: unknown = null;
  await runVoiceTurnWithSendFailureHandling(sessionId, async (signal) => {
    try {
      await sendVoiceTextTurnImpl({
        sessionId,
        settings,
        userText: text,
        playbackController,
        voiceAgentSessions: {
          sendTurn: (nextSessionId, userText, opts) =>
            voiceAgentSessions.sendInterruptingTextUpdate(nextSessionId, userText, opts),
        },
        signal,
      });
    } catch (error) {
      if (!signal.aborted && isVoiceConnectionDropError(error)) connectionDrop = error;
      throw error;
    }
  });
  if (connectionDrop) throw new VoiceUpdateDeliveryLostError(connectionDrop);
}

async function runAbortableVoiceTurn(sessionId: string, runner: (signal: AbortSignal) => Promise<void>): Promise<void> {
  const controller = new AbortController();
  if (activeTurnAbortController) {
    try {
      activeTurnAbortController.abort();
    } catch {
      // ignore
    }
  }
  activeTurnAbortController = controller;
  activeTurnAbortSessionId = sessionId;
  try {
    await runner(controller.signal);
  } finally {
    if (activeTurnAbortController === controller) {
      activeTurnAbortController = null;
      activeTurnAbortSessionId = null;
    }
  }
}

/** Disarms automatic input and discards recording without ending live voice; null means no input to await. */
export function cancelLocalVoiceRecording(): Promise<void> | null {
  deviceSttController.clearHandsFreeSession();
  sherpaSttController.clearHandsFreeSession();
  clearWebHandsFreeSession();
  if (inputShutdown) return inputShutdown.then(() => {});
  const starting = inputStartup;
  if (!starting && getLocalVoiceState().status !== 'recording') return null;
  return cancelRecording();

  async function cancelRecording(): Promise<void> {
    if (starting) await starting;
    if (inputShutdown) await inputShutdown;
    const current = getLocalVoiceState();
    const sessionId = current.sessionId;
    if (!sessionId) return;
    if (current.status === 'recording') {
      while (inFlight) await inFlight;
      const recording = getLocalVoiceState();
      if (recording.status === 'recording' && recording.sessionId === sessionId) {
        const stopping = stopLocalVoiceInput(sessionId);
        inFlight = stopping;
        try {
          await stopping;
        } catch (error) {
          patchLocalVoiceState(resolveLocalVoiceError(error, 'recording_stop_failed'));
          throw error;
        } finally {
          if (inFlight === stopping) inFlight = null;
        }
      }
    }

    if (getLocalVoiceState().status === 'recording' && getLocalVoiceState().sessionId === sessionId) {
      patchLocalVoiceState({ status: 'idle', sessionId, error: null });
    }
  }
}

export async function abortLocalVoiceTurn(sessionId: string): Promise<void> {
  const current = getLocalVoiceState();
  if (!current.sessionId) return;
  if (current.sessionId !== sessionId) return;

  playbackController.interrupt();
  if (activeTurnAbortController && activeTurnAbortSessionId === sessionId) {
    try {
      activeTurnAbortController.abort();
    } catch {
      // ignore
    }
  }
  await cancelLocalVoiceRecording();
  if (getLocalVoiceState().sessionId === sessionId) {
    patchLocalVoiceState({ status: 'idle', sessionId, error: null });
  }
}

function prewarmLocalVoiceAgentOnConnect(sessionId: string, params: Readonly<{ settings: any; config: any }>): void {
  const { config } = params;
  if (config?.conversationMode !== 'agent' || config?.agent?.prewarmOnConnect !== true) return;
  const playbackEpoch = playbackController.captureEpoch();

  fireAndForget(
    (async () => {
      const networkTimeoutMs = resolveVoiceNetworkTimeoutMs(config?.networkTimeoutMs, 15_000);
      const welcomeMode = config?.agent?.welcome?.mode === 'on_first_turn' ? 'on_first_turn' : 'immediate';
      const welcomeEnabled = config?.agent?.welcome?.enabled === true;
      const canSpeakWelcome = config?.tts?.autoSpeakReplies !== false;

      if (welcomeEnabled && welcomeMode === 'immediate' && canSpeakWelcome) {
        const assistantText = await voiceAgentSessions.ensureRunningAndMaybeWelcome(sessionId).catch(() => null);
        const text = typeof assistantText === 'string' ? assistantText.trim() : '';
        if (text) {
          voiceActivityController.appendAssistantText(sessionId, 'local_conversation', text);
          if (!playbackController.isEpochCurrent(playbackEpoch)) return;
          // The welcome plays while the mic is already being armed for the first turn. It only
          // owns the status when nothing else does, and hands it back when it finishes.
          let welcomeOwnsSpeakingStatus = false;
          await speakAssistantText({
            text,
            settings: params.settings,
            networkTimeoutMs,
            registerPlaybackStopper: playbackController.registerStopper,
            onSpeaking: () => {
              const state = getLocalVoiceState();
              if (state.status !== 'idle' || state.sessionId !== sessionId) return;
              welcomeOwnsSpeakingStatus = true;
              patchLocalVoiceState({ status: 'speaking' });
            },
          });
          const state = getLocalVoiceState();
          if (welcomeOwnsSpeakingStatus && state.status === 'speaking' && state.sessionId === sessionId) {
            patchLocalVoiceState({ status: 'idle' });
          }
        }
        return;
      }

      await voiceAgentSessions.ensureRunning(sessionId);
    })().catch((error) => {
      if (isUnsupportedVoiceAgentPrewarmError(error)) return;
      throw error;
    }),
    { tag: 'localVoiceEngine.prewarmLocalVoiceAgentOnConnect' },
  );
}

/**
 * Connects voice without opening the mic: the assistant can give live updates, and the user turns the mic
 * on with the primary control. Does nothing when voice is already on or a realtime call is active.
 */
export async function connectLocalVoiceSessionMuted(sessionId: string): Promise<void> {
  const realtimeStatus = (storage.getState() as any)?.realtimeStatus;
  if (realtimeStatus === 'connected' || realtimeStatus === 'connecting') return;
  if (getLocalVoiceState().sessionId || inFlight) return;
  const settings = storage.getState().settings as any;
  const { config } = resolveLocalVoiceAdapterSettings(settings);
  if (isVoiceAgentTargetUnsupported(sessionId, config)) return;
  patchLocalVoiceState({ status: 'idle', sessionId, error: null });
  prewarmLocalVoiceAgentOnConnect(sessionId, { settings, config });
}

export async function toggleLocalVoiceTurn(sessionId: string): Promise<void> {
  const realtimeStatus = (storage.getState() as any)?.realtimeStatus;
  if (realtimeStatus === 'connected' || realtimeStatus === 'connecting') {
    // Avoid audio-session conflicts: local voice should not start while a realtime call is active.
    return;
  }

  const initialState = getLocalVoiceState();
  const canAttemptBargeIn =
    initialState.status === 'speaking' && initialState.sessionId === sessionId && isVoiceBargeInEnabled(storage.getState().settings);
  const shouldNoopWhileSpeaking =
    initialState.status === 'speaking' && initialState.sessionId === sessionId && !isVoiceBargeInEnabled(storage.getState().settings);

  if (shouldNoopWhileSpeaking) {
    return;
  }

  if (inFlight && !canAttemptBargeIn) {
    // A tap while a turn is starting, transcribing, or waiting for its reply is not a request to
    // record once that turn finishes; cancelling a pending reply is the surface's cancel control.
    return;
  }

  const current = getLocalVoiceState();

  if (current.status === 'speaking') {
    if (current.sessionId !== sessionId) {
      return;
    }

    if (!isVoiceBargeInEnabled(storage.getState().settings)) {
      return;
    }

    lastBargeInAt = Date.now();
    playbackController.interrupt();
    if (inFlight) {
      await inFlight.catch(() => {});
      // The interrupted hands-free turn may have already re-armed the microphone.
      if (getLocalVoiceState().status === 'recording') return;
    }
  }

  if (current.status === 'idle' || current.status === 'speaking') {
    const settings = storage.getState().settings as any;
    const { config } = resolveLocalVoiceAdapterSettings(settings);
    if (isVoiceAgentTargetUnsupported(sessionId, config)) {
      // Fail before recording: the daemon voice agent would reject this provider only after the user spoke.
      patchLocalVoiceState({
        status: 'idle',
        error: 'voice_agent_target_unsupported',
        errorMessage: 'This session provider does not support agent voice mode. Switch Voice to Direct mode.',
      });
      return;
    }
    prewarmLocalVoiceAgentOnConnect(sessionId, { settings, config });
    const sttProvider = resolveLocalSttProvider(settings);
    const useDeviceStt = sttProvider === 'device';
    const useSherpaStt = sttProvider === 'local_neural';
    deviceSttController.setHandsFreeSession(useDeviceStt && config?.handsFree?.enabled === true ? sessionId : null);
    sherpaSttController.setHandsFreeSession(useSherpaStt && config?.handsFree?.enabled === true ? sessionId : null);
    webHandsFreeSessionId = !useDeviceStt && !useSherpaStt && isHandsFreeSttEnabled(settings) ? sessionId : null;
    inFlight = startLocalVoiceInput(sessionId, sttProvider).finally(() => {
      inFlight = null;
    });
    await inFlight;
    return;
  }

  if (current.status === 'recording') {
    if (current.sessionId !== sessionId) {
      return;
    }

    const settings = storage.getState().settings as any;
    const { config } = resolveLocalVoiceAdapterSettings(settings);
    const sttProvider = resolveLocalSttProvider(settings);
    const useDeviceStt = sttProvider === 'device';
    const useSherpaStt = sttProvider === 'local_neural';
    if (useDeviceStt) {
      deviceSttController.clearHandsFreeSession();
    }

    if (useSherpaStt) {
      sherpaSttController.clearHandsFreeSession();
    }

    if (!useDeviceStt && !useSherpaStt) {
      clearWebHandsFreeSession();
    }

    inFlight = (useDeviceStt
      ? stopDeviceSpeechRecognitionAndSend(sessionId)
      : useSherpaStt
        ? stopSherpaSpeechRecognitionAndSend(sessionId)
        : stopAndSendRecordedTurn(sessionId)).finally(() => {
      inFlight = null;
    });
    await inFlight;
  }
}

// Talking over a reply interrupts it (web only). Kill switch: localStorage['happier.voice.autoBargeIn'] = 'off'.
if (Platform.OS === 'web') {
  installAutoBargeIn({
    subscribe: subscribeLocalVoiceState,
    getState: getLocalVoiceState,
    isEnabled: () =>
      isVoiceBargeInEnabled(storage.getState().settings) &&
      (globalThis as any).localStorage?.getItem?.('happier.voice.autoBargeIn') !== 'off' &&
      isMicWantedForBargeIn(),
    startMonitor: startBargeInMonitor,
    setDucked: setWebPlaybackDucked,
    bargeIn: (sessionId, monitor) => {
      adoptBargeInHandoff(monitor);
      fireAndForget(toggleLocalVoiceTurn(sessionId), { tag: 'localVoiceEngine.autoBargeIn' });
    },
  });
}

export async function stopLocalVoiceSession(): Promise<void> {
  inputEpoch += 1;
  releaseBargeInHandoff();
  const current = getLocalVoiceState();
  if (!current.sessionId) return;

  playbackController.interrupt();

  const activeSessionId = current.sessionId;
  if (activeTurnAbortController && activeTurnAbortSessionId === activeSessionId) {
    try {
      activeTurnAbortController.abort();
    } catch {
      // ignore
    }
    activeTurnAbortController = null;
    activeTurnAbortSessionId = null;
  }

  if (typeof activeSessionId === 'string' && activeSessionId.trim().length > 0) {
    try {
      if (current.status === 'recording') await cancelLocalVoiceRecording();
      else await stopLocalVoiceInput(activeSessionId);
    } catch {
      // ignore
    }

    try {
      await voiceAgentSessions.stop(activeSessionId);
    } catch {
      // ignore
    }
  } else {
    deviceSttController.clearHandsFreeSession();
    sherpaSttController.clearHandsFreeSession();
    clearWebHandsFreeSession();
  }

  patchLocalVoiceState({ status: 'idle', sessionId: null, error: null });
}
