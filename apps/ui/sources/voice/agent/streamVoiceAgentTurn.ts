import { storage } from '@/sync/domains/state/storage';

import { voiceDiagnostic } from '@/voice/runtime/voiceDiagnostic';

import { createAbortRacer, mergeAbortSignals } from './voiceAgentAbort';
import { resolveVoiceTurnStreamReadConfig } from './resolveVoiceTurnStreamReadConfig';
import type { VoiceAgentHandle, VoiceAgentSendTurnOptions } from './types';

/**
 * Lifecycle RPCs carry no client deadline (a late acknowledgment stays authoritative). Starting a turn is quick,
 * so the turn stops waiting for that acknowledgment after this long and reports the outcome as unknown;
 * reading the started stream keeps its configured `turnStreamTimeoutMs`.
 */
export const VOICE_TURN_START_ACK_TIMEOUT_MS = 180_000;

export async function streamVoiceAgentTurn(params: Readonly<{
    sessionId: string;
    handle: VoiceAgentHandle;
    userText: string;
    displayUserText: string;
    options?: VoiceAgentSendTurnOptions;
}>): Promise<Readonly<{ assistantText: string; actions: NonNullable<Awaited<ReturnType<VoiceAgentHandle['client']['sendTurn']>>['actions']> }>> {
    const stallController = new AbortController();
    const mergedSignal = mergeAbortSignals([params.options?.signal, stallController.signal]);
    const abort = createAbortRacer(mergedSignal.signal);
    let stalled = false;
    let startAckTimer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
        stalled = true;
        stallController.abort();
    }, VOICE_TURN_START_ACK_TIMEOUT_MS);
    const stopStartAckTimer = () => {
        if (startAckTimer !== undefined) clearTimeout(startAckTimer);
        startAckTimer = undefined;
    };
    const resolveStreamReadConfig = () => {
        const settings: any = storage.getState().settings;
        const voiceCfg = settings?.voice?.adapters?.local_conversation ?? null;
        return resolveVoiceTurnStreamReadConfig(voiceCfg);
    };

    const streamCfg = resolveStreamReadConfig();
    const shouldResumeStreamStart = (() => {
        if (params.handle.backend !== 'daemon') return false;
        const settings: any = storage.getState().settings;
        const agentCfg = settings?.voice?.adapters?.local_conversation?.agent ?? null;
        return agentCfg?.transcript?.persistenceMode === 'persistent' && agentCfg?.resumabilityMode === 'provider_resume';
    })();

    let started: { streamId: string } | null = null;
    let startRequest: Promise<{ streamId: string }> | null = null;
    try {
        abort.throwIfAborted();
        const startIssuedAt = Date.now();
        voiceDiagnostic('turn.streamStart', { rpcSessionId: params.handle.rpcSessionId, resume: shouldResumeStreamStart });
        startRequest = params.handle.client.startTurnStream({
            sessionId: params.handle.rpcSessionId,
            voiceAgentId: params.handle.voiceAgentId,
            userText: params.userText,
            displayUserText: params.displayUserText,
            ...(shouldResumeStreamStart ? { resume: true } : {}),
            ...(params.options?.userTranscript ? { userTranscript: params.options.userTranscript } : {}),
        });
        started = await abort.race(startRequest);
        stopStartAckTimer();
        voiceDiagnostic('turn.streamStarted', { ms: Date.now() - startIssuedAt });
        abort.throwIfAborted();

        let cursor = 0;
        let mergedDeltaText = '';
        let doneAssistantText: string | null = null;
        let doneActions: NonNullable<Awaited<ReturnType<VoiceAgentHandle['client']['sendTurn']>>['actions']> = [];
        const startedAtMs = Date.now();

        while (true) {
            abort.throwIfAborted();
            const elapsedMs = Date.now() - startedAtMs;
            if (streamCfg.streamTimeoutMs !== null && elapsedMs >= streamCfg.streamTimeoutMs) break;

            const read = await abort.race(
                params.handle.client.readTurnStream({
                    sessionId: params.handle.rpcSessionId,
                    voiceAgentId: params.handle.voiceAgentId,
                    streamId: started.streamId,
                    cursor,
                    maxEvents: streamCfg.maxEvents,
                }),
            );

            cursor = read.nextCursor;

            for (const event of read.events) {
                if (event.t === 'delta' && typeof event.textDelta === 'string') {
                    await abort.race(Promise.resolve(params.options?.onTextDelta?.(event.textDelta)));
                    mergedDeltaText += event.textDelta;
                    continue;
                }
                if (event.t === 'done') {
                    doneAssistantText = event.assistantText;
                    doneActions = event.actions ?? [];
                    continue;
                }
                if (event.t === 'error') {
                    throw Object.assign(new Error(event.error || 'stream_failed'), {
                        rpcErrorCode: event.errorCode,
                    });
                }
            }

            if (read.done) {
                return { assistantText: (doneAssistantText ?? mergedDeltaText).trim(), actions: doneActions };
            }

            if (streamCfg.streamTimeoutMs === null) {
                await abort.race(new Promise((resolve) => setTimeout(resolve, streamCfg.pollIntervalMs)));
                continue;
            }

            const remainingMs = streamCfg.streamTimeoutMs - (Date.now() - startedAtMs);
            if (remainingMs <= 0) break;
            await abort.race(new Promise((resolve) => setTimeout(resolve, Math.min(streamCfg.pollIntervalMs, remainingMs))));
        }

        throw new Error('stream_timeout');
    } catch (error) {
        // Best effort: cancellation also has no client deadline, so the turn never waits on it. A start that is
        // acknowledged after the turn was abandoned is cancelled once its stream id arrives.
        const cancelStream = (streamId: string) => {
            void params.handle.client
                .cancelTurnStream({
                    sessionId: params.handle.rpcSessionId,
                    voiceAgentId: params.handle.voiceAgentId,
                    streamId,
                })
                .catch(() => {});
        };
        if (started) cancelStream(started.streamId);
        else if (startRequest) {
            const abandonedAt = Date.now();
            void startRequest.then((late) => {
                voiceDiagnostic('turn.streamLateAck', { msAfterAbandon: Date.now() - abandonedAt });
                cancelStream(late.streamId);
            }, (lateError) => {
                voiceDiagnostic('turn.streamStartFailed', { error: String((lateError as any)?.message ?? lateError).slice(0, 120) });
            });
        }
        if (stalled && !params.options?.signal?.aborted) {
            throw Object.assign(new Error('voice_turn_stalled'), { code: 'VOICE_TURN_STALLED', cause: error });
        }
        throw error;
    } finally {
        stopStartAckTimer();
        mergedSignal.dispose();
        abort.dispose();
    }
}
