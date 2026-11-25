import { describe, expect, it, vi } from 'vitest';

import {
    getStorage,
    registerLocalVoiceEngineHarnessHooks,
    setNextRecorderPrepareError,
    setPlatformOs,
} from './localVoiceEngine.testHarness';

const webPcm = vi.hoisted(() => ({
    supported: false,
    created: [] as Array<{ prepared: boolean; recording: boolean; stopped: boolean; uri: string | null }>,
}));

vi.mock('@/voice/input/webPcmRecorder', () => ({
    isWebPcmRecordingSupported: () => webPcm.supported,
    createWebPcmRecorder: () => {
        const recorder = {
            prepared: false,
            recording: false,
            stopped: false,
            uri: null as string | null,
            async prepareToRecordAsync() { recorder.prepared = true; },
            record() { recorder.recording = true; },
            async stop() { recorder.stopped = true; recorder.uri = 'blob:pcm-wav'; },
        };
        webPcm.created.push(recorder);
        return recorder;
    },
}));

describe('local voice engine recording lifecycle', () => {
    registerLocalVoiceEngineHarnessHooks();

    it('records PCM WAV on web when WebAudio capture is available', async () => {
        setPlatformOs('web');
        webPcm.supported = true;
        webPcm.created.length = 0;
        try {
            const { toggleLocalVoiceTurn, stopLocalVoiceSession, getLocalVoiceState } = await import('./localVoiceEngine');
            await toggleLocalVoiceTurn('s1');
            expect(webPcm.created).toHaveLength(1);
            expect(webPcm.created[0]).toMatchObject({ prepared: true, recording: true });
            expect(getLocalVoiceState()).toMatchObject({ status: 'recording', sessionId: 's1' });

            await stopLocalVoiceSession();
            expect(webPcm.created[0]!.stopped).toBe(true);
        } finally {
            webPcm.supported = false;
        }
    });

    it('rejects an agent-mode target without local voice control before opening the microphone', async () => {
        webPcm.created.length = 0;
        const storage = await getStorage();
        const settings = storage.getState().settings;
        storage.__setState({
            sessions: { s1: { id: 's1', active: true, presence: 'online', metadata: { flavor: 'copilot' } } },
            settings: {
                ...settings,
                voice: {
                    ...settings.voice,
                    adapters: {
                        ...settings.voice.adapters,
                        local_conversation: {
                            ...settings.voice.adapters.local_conversation,
                            conversationMode: 'agent',
                            agent: { ...(settings.voice.adapters.local_conversation.agent ?? {}), backend: 'daemon' },
                        },
                    },
                },
            },
        });

        const { toggleLocalVoiceTurn, getLocalVoiceState } = await import('./localVoiceEngine');
        await toggleLocalVoiceTurn('s1');

        expect(getLocalVoiceState()).toMatchObject({ status: 'idle', error: 'voice_agent_target_unsupported' });
    });

    it('starts and stops browser recording with the web-only Expo constructor', async () => {
        setPlatformOs('web');

        const { toggleLocalVoiceTurn, stopLocalVoiceSession, getLocalVoiceState } = await import('./localVoiceEngine');
        await toggleLocalVoiceTurn('s1');
        expect(getLocalVoiceState()).toMatchObject({ status: 'recording', sessionId: 's1', error: null });

        await stopLocalVoiceSession();
        expect(getLocalVoiceState()).toMatchObject({ status: 'idle', sessionId: null, error: null });
    });

    it('cleans up and reports an error when recording initialization fails', async () => {
        setNextRecorderPrepareError(new Error('prepare failed'));

        const { toggleLocalVoiceTurn, getLocalVoiceState } = await import('./localVoiceEngine');
        await expect(toggleLocalVoiceTurn('s1')).rejects.toThrow('prepare failed');
        expect(getLocalVoiceState().status).toBe('idle');
        expect(getLocalVoiceState().error).toBe('recording_start_failed');
    });

    it('throws when STT base URL is missing', async () => {
        const storage = await getStorage();
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    adapters: {
                        ...storage.getState().settings.voice.adapters,
                        local_conversation: {
                            ...storage.getState().settings.voice.adapters.local_conversation,
                            stt: {
                                ...storage.getState().settings.voice.adapters.local_conversation.stt,
                                baseUrl: '',
                            },
                        },
                    },
                },
            },
        });

        const { toggleLocalVoiceTurn, getLocalVoiceState } = await import('./localVoiceEngine');
        await toggleLocalVoiceTurn('s1');
        await expect(toggleLocalVoiceTurn('s1')).rejects.toThrow('missing_stt_base_url');

        expect(globalThis.fetch).toHaveBeenCalledTimes(0);
        expect(getLocalVoiceState().status).toBe('idle');
        expect(getLocalVoiceState().error).toBe('missing_stt_base_url');
    });

    it('resets to idle when STT request throws (network error)', async () => {
        (globalThis.fetch as any).mockRejectedValueOnce(new Error('network down'));

        const { toggleLocalVoiceTurn, getLocalVoiceState } = await import('./localVoiceEngine');
        await toggleLocalVoiceTurn('s1');
        await expect(toggleLocalVoiceTurn('s1')).resolves.toBeUndefined();

        expect(getLocalVoiceState().status).toBe('idle');
        expect(getLocalVoiceState().error).toBe('stt_failed');
    });

    it('times out STT request and resets to idle', async () => {
        const storage = await getStorage();
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    adapters: {
                        ...storage.getState().settings.voice.adapters,
                        local_conversation: {
                            ...storage.getState().settings.voice.adapters.local_conversation,
                            networkTimeoutMs: 50,
                        },
                    },
                },
            },
        });

        (globalThis.fetch as any).mockImplementationOnce((_url: string, init?: RequestInit) => {
            return new Promise<Response>((_resolve, reject) => {
                const signal = init?.signal;
                if (!signal) return;
                signal.addEventListener(
                    'abort',
                    () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })),
                    { once: true },
                );
            });
        });

        const { toggleLocalVoiceTurn, getLocalVoiceState } = await import('./localVoiceEngine');
        await toggleLocalVoiceTurn('s1');

        const stopPromise = toggleLocalVoiceTurn('s1');
        await new Promise((resolve) => setTimeout(resolve, 100));
        await expect(stopPromise).resolves.toBeUndefined();

        expect(getLocalVoiceState().status).toBe('idle');
        expect(getLocalVoiceState().error).toBe('stt_timeout');
    });

    it.each([
        [401, 'stt_auth_failed'],
        [403, 'stt_auth_failed'],
        [429, 'stt_rate_limited'],
        [500, 'stt_failed'],
    ])('reports HTTP %i from the STT service as %s instead of silently dropping the turn', async (status, code) => {
        (globalThis.fetch as any).mockResolvedValueOnce(new Response('{}', { status }));

        const { toggleLocalVoiceTurn, getLocalVoiceState } = await import('./localVoiceEngine');
        await toggleLocalVoiceTurn('s1');
        await expect(toggleLocalVoiceTurn('s1')).resolves.toBeUndefined();

        expect(getLocalVoiceState().status).toBe('idle');
        expect(getLocalVoiceState().error).toBe(code);
    });
});
