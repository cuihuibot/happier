import { describe, expect, it, vi } from 'vitest';

import {
  emitSpeechRecEvent,
  getStorage,
  openRecorders,
  registerLocalVoiceEngineHarnessHooks,
  setNextRecorderPrepareGate,
  submitMessage,
  speechRecStart,
  speechRecStop,
} from './localVoiceEngine.testHarness';

describe('local voice engine stop', () => {
  registerLocalVoiceEngineHarnessHooks();

  it('stops an in-progress recording turn without sending', async () => {
    const { toggleLocalVoiceTurn, getLocalVoiceState, stopLocalVoiceSession } = await import('./localVoiceEngine');

    await toggleLocalVoiceTurn('s1');
    expect(getLocalVoiceState().status).toBe('recording');

    await stopLocalVoiceSession();
    expect(getLocalVoiceState().status).toBe('idle');
    expect(submitMessage).not.toHaveBeenCalled();
    expect((globalThis.fetch as any).mock.calls.length).toBe(0);
  });

  it('releases a recorder that was still starting when the session stopped', async () => {
    const { toggleLocalVoiceTurn, getLocalVoiceState, stopLocalVoiceSession } = await import('./localVoiceEngine');
    let openMic!: () => void;
    let micRequested = false;
    const micGranted = new Promise<void>((resolve) => { openMic = resolve; });
    setNextRecorderPrepareGate({
      then: (onGranted, onFailed) => {
        micRequested = true;
        return micGranted.then(onGranted, onFailed);
      },
    });

    const starting = toggleLocalVoiceTurn('s1');
    await vi.waitFor(() => expect(micRequested).toBe(true));
    const stopping = stopLocalVoiceSession();
    openMic();
    await Promise.all([starting, stopping]);

    expect(openRecorders.size).toBe(0);
    expect(getLocalVoiceState().status).toBe('idle');
  });

  it('stops device STT recording without sending', async () => {
    const storage = await getStorage();
    storage.__setState({
      settings: {
        ...storage.getState().settings,
        voice: {
          ...storage.getState().settings.voice,
          providerId: 'local_direct',
          adapters: {
            ...storage.getState().settings.voice.adapters,
            local_direct: {
              ...storage.getState().settings.voice.adapters.local_direct,
              stt: {
                ...storage.getState().settings.voice.adapters.local_direct.stt,
                useDeviceStt: true,
                baseUrl: null,
              },
              tts: {
                ...storage.getState().settings.voice.adapters.local_direct.tts,
                autoSpeakReplies: false,
              },
            },
          },
        },
      },
    });

    const { toggleLocalVoiceTurn, stopLocalVoiceSession } = await import('./localVoiceEngine');

    await toggleLocalVoiceTurn('s1');
    expect(speechRecStart).toHaveBeenCalledTimes(1);

    const stopPromise = stopLocalVoiceSession();
    expect(speechRecStop).toHaveBeenCalledTimes(1);
    emitSpeechRecEvent('end', {});
    await stopPromise;

    expect(submitMessage).not.toHaveBeenCalled();
  });
});

