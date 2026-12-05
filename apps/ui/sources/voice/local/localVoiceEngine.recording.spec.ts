import { describe, expect, it, vi } from 'vitest';

import {
    enqueuePendingMessage,
    expoSpeechSpeak,
    expoSpeechStop,
    getStorage,
    registerLocalVoiceEngineHarnessHooks,
    setNextRecorderPrepareError,
    setPlatformOs,
    submitMessage,
} from './localVoiceEngine.testHarness';

const webPcm = vi.hoisted(() => ({
    supported: false,
    prepareGate: null as Promise<void> | null,
    created: [] as Array<{ prepared: boolean; recording: boolean; stopped: boolean; uri: string | null; options?: any; prepended: Float32Array | null; heard: boolean }>,
}));

const bargeInMonitors = vi.hoisted(() => [] as Array<{ handlers: any; stop: any; takeAudio: any }>);

vi.mock('@/voice/input/bargeInMonitor', () => ({
    startBargeInMonitor: (handlers: any) => {
        const monitor = {
            handlers,
            stop: vi.fn(),
            takeAudio: vi.fn(() => new Float32Array([0.1, 0.2, 0.3])),
        };
        bargeInMonitors.push(monitor);
        return monitor;
    },
}));

vi.mock('@/voice/input/webPcmRecorder', () => ({
    isWebPcmRecordingSupported: () => webPcm.supported,
    createWebPcmRecorder: (options?: any) => {
        const recorder = {
            options,
            prepared: false,
            recording: false,
            stopped: false,
            uri: null as string | null,
            prepended: null as Float32Array | null,
            heard: false,
            heardSpeech() { return recorder.heard; },
            prependAudio(samples: Float32Array) { recorder.prepended = samples; },
            async prepareToRecordAsync() { await webPcm.prepareGate; recorder.prepared = true; },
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
            expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:pcm-wav');
        } finally {
            webPcm.supported = false;
        }
    });

    it.each([200, 503])('releases the recording blob after STT returns HTTP %i', async (status) => {
        setPlatformOs('web');
        webPcm.supported = true;
        webPcm.created.length = 0;
        let finishTranscription!: () => void;
        const response = new Promise<Response>((resolve) => {
            finishTranscription = () => resolve(new Response(JSON.stringify({ text: 'test recording' }), { status }));
        });
        vi.mocked(globalThis.fetch).mockImplementation(async (input) =>
            String(input).startsWith('blob:')
                ? new Response(new Blob([], { type: 'audio/wav' }))
                : response);
        try {
            const engine = await import('./localVoiceEngine');
            await engine.toggleLocalVoiceTurn('s1');
            const sending = engine.toggleLocalVoiceTurn('s1');
            await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
            expect(URL.revokeObjectURL).not.toHaveBeenCalled();
            finishTranscription();
            await sending;

            expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:pcm-wav');
            expect(engine.getLocalVoiceState().error).toBe(status === 200 ? null : 'stt_failed');
        } finally {
            webPcm.supported = false;
        }
    });

    it('keeps a single microphone recorder when the user barges in on a hands-free reply', async () => {
        setPlatformOs('web');
        webPcm.supported = true;
        webPcm.created.length = 0;
        try {
            const storage = await getStorage();
            const settings = storage.getState().settings;
            const adapter = settings.voice.adapters.local_conversation;
            storage.__setState({
                settings: {
                    ...settings,
                    voice: {
                        ...settings.voice,
                        adapters: {
                            ...settings.voice.adapters,
                            local_conversation: {
                                ...adapter,
                                handsFree: { ...adapter.handsFree, enabled: true },
                                tts: {
                                    ...adapter.tts,
                                    autoSpeakReplies: true,
                                    provider: 'device',
                                    bargeInEnabled: true,
                                },
                            },
                        },
                    },
                },
            });
            (globalThis.fetch as any).mockImplementation(async (url: string) =>
                String(url).startsWith('blob:')
                    ? { blob: async () => new Blob([], { type: 'audio/wav' }) }
                    : { ok: true, json: async () => ({ text: 'first turn' }) });
            const onStoppedRef: { current: (() => void) | undefined } = { current: undefined };
            expoSpeechSpeak.mockImplementation((_text: string, opts: any) => {
                onStoppedRef.current = typeof opts?.onStopped === 'function' ? opts.onStopped : undefined;
            });
            expoSpeechStop.mockImplementation(() => onStoppedRef.current?.());
            submitMessage.mockImplementationOnce(() => {
                storage.__setState({
                    sessionMessages: {
                        s1: { messages: [{ id: 'm1', kind: 'agent-text', text: 'Hi there', createdAt: Date.now() + 60_000 }] },
                    },
                });
                storage.__notify();
            });

            const { toggleLocalVoiceTurn, stopLocalVoiceSession, getLocalVoiceState } = await import('./localVoiceEngine');
            await toggleLocalVoiceTurn('s1');
            webPcm.created[0]!.options.endpointing.onEndpoint();
            await vi.waitFor(() => expect(getLocalVoiceState().status).toBe('speaking'));

            await toggleLocalVoiceTurn('s1');
            const live = () => webPcm.created.filter((r) => r.recording && !r.stopped);
            expect(live()).toHaveLength(1);
            // The re-armed recorder opens while the user is still talking over the reply.
            expect(live()[0]!.options?.echoCancellation).toBe(true);

            await stopLocalVoiceSession();
            expect(live()).toHaveLength(0);
        } finally {
            webPcm.supported = false;
        }
    });

    it('records a barge-in turn with echo cancellation, since raw capture right after the monitor comes out muted', async () => {
        setPlatformOs('web');
        webPcm.supported = true;
        webPcm.created.length = 0;
        try {
            const storage = await getStorage();
            const settings = storage.getState().settings;
            const adapter = settings.voice.adapters.local_conversation;
            storage.__setState({
                settings: {
                    ...settings,
                    voice: {
                        ...settings.voice,
                        adapters: {
                            ...settings.voice.adapters,
                            local_conversation: {
                                ...adapter,
                                tts: { ...adapter.tts, autoSpeakReplies: true, provider: 'device', bargeInEnabled: true },
                            },
                        },
                    },
                },
            });
            (globalThis.fetch as any).mockImplementation(async (url: string) =>
                String(url).startsWith('blob:')
                    ? { blob: async () => new Blob([], { type: 'audio/wav' }) }
                    : { ok: true, json: async () => ({ text: 'first turn' }) });
            const onStoppedRef: { current: (() => void) | undefined } = { current: undefined };
            expoSpeechSpeak.mockImplementation((_text: string, opts: any) => {
                onStoppedRef.current = typeof opts?.onStopped === 'function' ? opts.onStopped : undefined;
            });
            expoSpeechStop.mockImplementation(() => onStoppedRef.current?.());
            submitMessage.mockImplementationOnce(() => {
                storage.__setState({
                    sessionMessages: {
                        s1: { messages: [{ id: 'm1', kind: 'agent-text', text: 'Hi there', createdAt: Date.now() + 60_000 }] },
                    },
                });
                storage.__notify();
            });

            const { toggleLocalVoiceTurn, stopLocalVoiceSession, getLocalVoiceState } = await import('./localVoiceEngine');
            await toggleLocalVoiceTurn('s1');
            const sendTurn = toggleLocalVoiceTurn('s1');
            await vi.waitFor(() => expect(getLocalVoiceState().status).toBe('speaking'));
            await toggleLocalVoiceTurn('s1');
            await sendTurn;

            expect(webPcm.created).toHaveLength(2);
            expect(webPcm.created[0]!.options?.echoCancellation).not.toBe(true);
            expect(webPcm.created[1]!.options?.echoCancellation).toBe(true);
            await stopLocalVoiceSession();
        } finally {
            webPcm.supported = false;
        }
    });

    async function speakReplyOverWebRecorder(opts: { handsFree?: boolean } = {}) {
        setPlatformOs('web');
        webPcm.supported = true;
        webPcm.created.length = 0;
        bargeInMonitors.length = 0;
        const storage = await getStorage();
        const settings = storage.getState().settings;
        const adapter = settings.voice.adapters.local_conversation;
        storage.__setState({
            settings: {
                ...settings,
                voice: {
                    ...settings.voice,
                    adapters: {
                        ...settings.voice.adapters,
                        local_conversation: {
                            ...adapter,
                            ...(opts.handsFree ? { handsFree: { ...adapter.handsFree, enabled: true } } : {}),
                            tts: { ...adapter.tts, autoSpeakReplies: true, provider: 'device', bargeInEnabled: true },
                        },
                    },
                },
            },
        });
        (globalThis.fetch as any).mockImplementation(async (url: string) =>
            String(url).startsWith('blob:')
                ? { blob: async () => new Blob([], { type: 'audio/wav' }) }
                : { ok: true, json: async () => ({ text: 'first turn' }) });
        const onStoppedRef: { current: (() => void) | undefined } = { current: undefined };
        expoSpeechSpeak.mockImplementation((_text: string, o: any) => {
            onStoppedRef.current = typeof o?.onStopped === 'function' ? o.onStopped : undefined;
        });
        expoSpeechStop.mockImplementation(() => onStoppedRef.current?.());
        submitMessage.mockImplementationOnce(() => {
            storage.__setState({
                sessionMessages: {
                    s1: { messages: [{ id: 'm1', kind: 'agent-text', text: 'Hi there', createdAt: Date.now() + 60_000 }] },
                },
            });
            storage.__notify();
        });
        const engine = await import('./localVoiceEngine');
        await engine.toggleLocalVoiceTurn('s1');
        if (opts.handsFree) webPcm.created[0]!.options.endpointing.onEndpoint();
        const sendTurn = opts.handsFree ? Promise.resolve() : engine.toggleLocalVoiceTurn('s1');
        await vi.waitFor(() => expect(engine.getLocalVoiceState().status).toBe('speaking'));
        await vi.waitFor(() => expect(bargeInMonitors).toHaveLength(1));
        return { engine, sendTurn, storage };
    }

    it('starts an interrupted turn with the audio the barge-in monitor already heard', async () => {
        try {
            const { engine, sendTurn } = await speakReplyOverWebRecorder({ handsFree: true });
            const monitor = bargeInMonitors[0]!;
            monitor.handlers.onBargeIn();
            await vi.waitFor(() => expect(engine.getLocalVoiceState().status).toBe('recording'));
            await vi.waitFor(() => expect(monitor.stop).toHaveBeenCalled());
            await sendTurn;

            const live = webPcm.created.filter((r) => r.recording && !r.stopped);
            expect(live).toHaveLength(1);
            expect(Array.from(live[0]!.prepended ?? [])).toEqual([
                expect.closeTo(0.1, 5), expect.closeTo(0.2, 5), expect.closeTo(0.3, 5),
            ]);
            await engine.stopLocalVoiceSession();
        } finally {
            webPcm.supported = false;
        }
    });

    it('speaks a session update while hands-free is only listening, with the mic closed, then listens again', async () => {
        setPlatformOs('web');
        webPcm.supported = true;
        webPcm.created.length = 0;
        try {
            const storage = await getStorage();
            const settings = storage.getState().settings;
            const adapter = settings.voice.adapters.local_conversation;
            storage.__setState({
                settings: {
                    ...settings,
                    voice: {
                        ...settings.voice,
                        adapters: {
                            ...settings.voice.adapters,
                            local_conversation: {
                                ...adapter,
                                handsFree: { ...adapter.handsFree, enabled: true },
                                tts: { ...adapter.tts, autoSpeakReplies: true, provider: 'device', bargeInEnabled: true },
                            },
                        },
                    },
                },
            });
            const liveWhileSpeaking: number[] = [];
            expoSpeechSpeak.mockImplementation((_text: string, opts: any) => {
                liveWhileSpeaking.push(webPcm.created.filter((r) => r.recording && !r.stopped).length);
                opts?.onDone?.();
            });
            submitMessage.mockImplementationOnce(() => {
                storage.__setState({
                    sessionMessages: {
                        s1: { messages: [{ id: 'm1', kind: 'agent-text', text: 'Docs site finished.', createdAt: Date.now() + 60_000 }] },
                    },
                });
                storage.__notify();
            });

            const engine = await import('./localVoiceEngine');
            await engine.toggleLocalVoiceTurn('s1');
            expect(engine.canSpeakLocalVoiceUpdateNow()).toBe(true);

            await engine.sendLocalVoiceAgentTextUpdate('s1', 'Docs site finished.');

            expect(liveWhileSpeaking).toEqual([0]);
            expect(webPcm.created[0]!.stopped).toBe(true);
            expect(globalThis.fetch).not.toHaveBeenCalled();
            await vi.waitFor(() => expect(engine.getLocalVoiceState().status).toBe('recording'));
            expect(webPcm.created.filter((r) => r.recording && !r.stopped)).toHaveLength(1);
            await engine.stopLocalVoiceSession();
        } finally {
            webPcm.supported = false;
        }
    });

    it('keeps the mic closed while speaking an update after the user paused hands-free', async () => {
        setPlatformOs('web');
        webPcm.supported = true;
        webPcm.created.length = 0;
        bargeInMonitors.length = 0;
        try {
            const storage = await getStorage();
            const settings = storage.getState().settings;
            const adapter = settings.voice.adapters.local_conversation;
            storage.__setState({
                settings: {
                    ...settings,
                    voice: {
                        ...settings.voice,
                        adapters: {
                            ...settings.voice.adapters,
                            local_conversation: {
                                ...adapter,
                                handsFree: { ...adapter.handsFree, enabled: true },
                                tts: { ...adapter.tts, autoSpeakReplies: true, provider: 'device', bargeInEnabled: true },
                            },
                        },
                    },
                },
            });
            const monitorsWhileSpeaking: number[] = [];
            expoSpeechSpeak.mockImplementation((_text: string, opts: any) => {
                monitorsWhileSpeaking.push(bargeInMonitors.length);
                opts?.onDone?.();
            });
            submitMessage.mockImplementationOnce(() => {
                storage.__setState({
                    sessionMessages: {
                        s1: { messages: [{ id: 'm1', kind: 'agent-text', text: 'Docs site finished.', createdAt: Date.now() + 60_000 }] },
                    },
                });
                storage.__notify();
            });

            const engine = await import('./localVoiceEngine');
            await engine.toggleLocalVoiceTurn('s1');
            await engine.cancelLocalVoiceRecording();
            expect(liveRecorders()).toHaveLength(0);

            await engine.sendLocalVoiceAgentTextUpdate('s1', 'Docs site finished.');

            expect(monitorsWhileSpeaking).toEqual([0]);
            expect(bargeInMonitors).toHaveLength(0);
            expect(liveRecorders()).toHaveLength(0);
            expect(engine.getLocalVoiceState().status).not.toBe('recording');
            await engine.stopLocalVoiceSession();
        } finally {
            webPcm.supported = false;
        }
    });

    async function listenHandsFreeInAgentMode(networkTimeoutMs = 15_000) {
        setPlatformOs('web');
        webPcm.supported = true;
        webPcm.created.length = 0;
        const storage = await getStorage();
        const settings = storage.getState().settings;
        const adapter = settings.voice.adapters.local_conversation;
        storage.__setState({
            settings: {
                ...settings,
                voice: {
                    ...settings.voice,
                    adapters: {
                        ...settings.voice.adapters,
                        local_conversation: {
                            ...adapter,
                            conversationMode: 'agent',
                            networkTimeoutMs,
                            handsFree: { ...adapter.handsFree, enabled: true },
                            agent: { ...adapter.agent, backend: 'daemon' },
                        },
                    },
                },
            },
            sessions: { s1: { id: 's1', active: true, presence: 'online', metadata: { flavor: 'claude' } } },
        });
        // The queue already delivers this update elsewhere, so sending returns before its reply is spoken.
        enqueuePendingMessage.mockImplementationOnce(async (_s: string, _t: string, _d: unknown, _m: unknown, options: { localId?: string }) => ({
            localId: String(options?.localId ?? ''),
            settled: true,
        }));
        const engine = await import('./localVoiceEngine');
        await engine.toggleLocalVoiceTurn('s1');
        expect(engine.canSpeakLocalVoiceUpdateNow()).toBe(true);
        return engine;
    }

    /** The harness resets modules per test, so state is patched through the engine's own module instance. */
    async function patchLocalVoiceState(patch: Record<string, unknown>) {
        const { patchLocalVoiceState: patchState } = await import('./localVoiceState');
        patchState(patch);
    }

    const liveRecorders = () => webPcm.created.filter((r) => r.recording && !r.stopped);

    it('listens again only after a queued update reply has finished speaking', async () => {
        try {
            const engine = await listenHandsFreeInAgentMode();
            const updating = engine.sendLocalVoiceAgentTextUpdate('s1', 'Docs site finished.');
            await vi.waitFor(() => expect(webPcm.created[0]!.stopped).toBe(true));
            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(liveRecorders()).toHaveLength(0);

            await patchLocalVoiceState({ status: 'sending' });
            await patchLocalVoiceState({ status: 'speaking' });
            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(liveRecorders()).toHaveLength(0);

            await patchLocalVoiceState({ status: 'idle' });
            await updating;
            await vi.waitFor(() => expect(engine.getLocalVoiceState().status).toBe('recording'));
            expect(liveRecorders()).toHaveLength(1);
            await engine.stopLocalVoiceSession();
            expect(liveRecorders()).toHaveLength(0);
        } finally {
            webPcm.supported = false;
        }
    });

    it('listens again when a queued update never produces a reply', async () => {
        try {
            const engine = await listenHandsFreeInAgentMode(50);
            await engine.sendLocalVoiceAgentTextUpdate('s1', 'Docs site finished.');

            await vi.waitFor(() => expect(engine.getLocalVoiceState().status).toBe('recording'));
            expect(liveRecorders()).toHaveLength(1);
            await engine.stopLocalVoiceSession();
        } finally {
            webPcm.supported = false;
        }
    });

    it('leaves the mic to the user when they start talking before a queued update reply', async () => {
        try {
            const engine = await listenHandsFreeInAgentMode(50);
            const updating = engine.sendLocalVoiceAgentTextUpdate('s1', 'Docs site finished.');
            await vi.waitFor(() => expect(webPcm.created[0]!.stopped).toBe(true));
            await engine.toggleLocalVoiceTurn('s1');
            await updating;
            await new Promise((resolve) => setTimeout(resolve, 80));

            expect(liveRecorders()).toHaveLength(1);
            await engine.stopLocalVoiceSession();
            expect(liveRecorders()).toHaveLength(0);
        } finally {
            webPcm.supported = false;
        }
    });

    it('holds a session update while hands-free is still reopening the mic after a reply', async () => {
        let openMic!: () => void;
        try {
            const engine = await listenHandsFreeInAgentMode();
            await engine.stopLocalVoiceSession();
            webPcm.prepareGate = new Promise<void>((resolve) => { openMic = resolve; });
            const reopening = engine.toggleLocalVoiceTurn('s1');
            await vi.waitFor(() => expect(webPcm.created).toHaveLength(2));

            expect(engine.canSpeakLocalVoiceUpdateNow()).toBe(false);
            openMic();
            await reopening;
            expect(engine.canSpeakLocalVoiceUpdateNow()).toBe(true);
            await engine.stopLocalVoiceSession();
        } finally {
            openMic?.();
            webPcm.prepareGate = null;
            webPcm.supported = false;
        }
    });

    it('lets the voice button start listening again when an earlier recorder lost its recording state', async () => {
        try {
            const engine = await listenHandsFreeInAgentMode();
            // A reply that spoke over the open mic left the state idle while that recorder kept running.
            await patchLocalVoiceState({ status: 'idle' });

            await engine.toggleLocalVoiceTurn('s1');

            expect(webPcm.created[0]!.stopped).toBe(true);
            expect(liveRecorders()).toHaveLength(1);
            expect(liveRecorders()[0]).toBe(webPcm.created[1]);
            expect(engine.getLocalVoiceState().status).toBe('recording');
            await engine.stopLocalVoiceSession();
            expect(liveRecorders()).toHaveLength(0);
        } finally {
            webPcm.supported = false;
        }
    });

    it('holds a session update while the user is speaking into the hands-free mic', async () => {
        setPlatformOs('web');
        webPcm.supported = true;
        webPcm.created.length = 0;
        try {
            const storage = await getStorage();
            const settings = storage.getState().settings;
            const adapter = settings.voice.adapters.local_conversation;
            storage.__setState({
                settings: {
                    ...settings,
                    voice: {
                        ...settings.voice,
                        adapters: { ...settings.voice.adapters, local_conversation: { ...adapter, handsFree: { ...adapter.handsFree, enabled: true } } },
                    },
                },
            });
            const engine = await import('./localVoiceEngine');
            await engine.toggleLocalVoiceTurn('s1');
            webPcm.created[0]!.heard = true;

            expect(engine.canSpeakLocalVoiceUpdateNow()).toBe(false);
            await engine.stopLocalVoiceSession();
        } finally {
            webPcm.supported = false;
        }
    });

    it('closes a handed-over barge-in monitor when no recording claims it', async () => {
        try {
            const { engine, storage } = await speakReplyOverWebRecorder();
            const monitor = bargeInMonitors[0]!;
            storage.__setState({ realtimeStatus: 'connected' });
            monitor.handlers.onBargeIn();
            await vi.waitFor(() => expect(monitor.stop).toHaveBeenCalled(), { timeout: 5_000 });
            expect(monitor.takeAudio).not.toHaveBeenCalled();
            storage.__setState({ realtimeStatus: 'disconnected' });
            await engine.stopLocalVoiceSession();
        } finally {
            webPcm.supported = false;
        }
    }, 10_000);

    it('rejects an agent-mode target without local voice control before opening the microphone', async () => {
        webPcm.created.length = 0;
        const storage = await getStorage();
        const settings = storage.getState().settings;
        storage.__setState({
            sessions: { s1: { id: 's1', active: true, presence: 'online', metadata: { flavor: 'gemini' } } },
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
