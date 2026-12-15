import { isRpcMethodNotAvailableError, type RpcErrorCarrier } from '@/sync/runtime/rpcErrors';

export function isVoiceAgentBusyError(error: unknown): boolean {
    const err: any = error;
    if (typeof err?.rpcErrorCode === 'string' && (err.rpcErrorCode === 'VOICE_AGENT_BUSY' || err.rpcErrorCode === 'execution_run_busy')) {
        return true;
    }
    if (typeof err?.message === 'string') {
        return (
            err.message.includes('VOICE_AGENT_BUSY')
            || err.message.includes('execution_run_busy')
            || err.message.includes('Voice agent busy')
        );
    }
    return false;
}

export function isVoiceAgentNotFoundError(error: unknown): boolean {
    const err: any = error;
    // A run stopped by another client (or cancelled) stays listed but refuses work as "Not running";
    // the cached handle is as stale as a missing run.
    if (err?.rpcErrorCode === 'execution_run_not_allowed' && typeof err?.message === 'string' && err.message.trim() === 'Not running') {
        return true;
    }
    if (
        typeof err?.rpcErrorCode === 'string'
        && (
            err.rpcErrorCode === 'VOICE_AGENT_NOT_FOUND'
            || err.rpcErrorCode === 'execution_run_not_found'
            || err.rpcErrorCode === 'execution_run_stream_not_found'
        )
    ) {
        return true;
    }
    if (typeof err?.message === 'string') {
        return (
            err.message.includes('VOICE_AGENT_NOT_FOUND')
            || err.message.includes('Voice agent not found')
            || err.message.includes('execution_run_not_found')
            || err.message.includes('execution_run_stream_not_found')
        );
    }
    return false;
}

export function isVoiceAgentRpcMethodUnavailable(error: unknown): error is RpcErrorCarrier {
    return typeof error === 'object' && error !== null && isRpcMethodNotAvailableError(error as RpcErrorCarrier);
}

/**
 * The turn most likely never reached the assistant: the connection to the voice conversation dropped,
 * or the voice process never acknowledged starting the turn.
 */
export function isVoiceConnectionDropError(error: unknown): boolean {
    if (isVoiceAgentRpcMethodUnavailable(error)) return true;
    if ((error as any)?.code === 'VOICE_TURN_STALLED') return true;
    const message = typeof (error as any)?.message === 'string' ? (error as any).message.toLowerCase() : '';
    return message.includes('socket has been disconnected')
        || message.includes('transport close')
        || message.includes('voice_turn_stalled');
}

/** A spoken update did not reach the assistant because the connection dropped; the sender may resend it. */
export class VoiceUpdateDeliveryLostError extends Error {
    readonly cause: unknown;
    constructor(cause: unknown) {
        super(`voice_update_delivery_lost: ${(cause as any)?.message ?? String(cause)}`);
        this.name = 'VoiceUpdateDeliveryLostError';
        this.cause = cause;
    }
}
