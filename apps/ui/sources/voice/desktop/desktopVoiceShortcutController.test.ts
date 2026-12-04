import { describe, expect, it, vi } from 'vitest';

import type { VoiceSessionSnapshot } from '@/voice/session/types';

import { createDesktopVoiceShortcutController } from './desktopVoiceShortcutController';

function snapshot(overrides: Partial<VoiceSessionSnapshot> = {}): VoiceSessionSnapshot {
  return {
    adapterId: 'local_conversation',
    sessionId: 'voice-1',
    status: 'connected',
    mode: 'idle',
    canStop: true,
    ...overrides,
  };
}

function harness(initial: VoiceSessionSnapshot) {
  let current = initial;
  let clock = 0;
  const startVoice = vi.fn(async () => {
    current = snapshot({ mode: 'listening' });
  });
  const toggleLocalTurn = vi.fn(async () => {
    current = current.mode === 'listening' ? snapshot({ mode: 'thinking' }) : snapshot({ mode: 'listening' });
  });
  const toggleSession = vi.fn(async () => {});
  const controller = createDesktopVoiceShortcutController({
    getSnapshot: () => current,
    startVoice,
    toggleLocalTurn,
    toggleSession,
    now: () => clock,
  });
  return {
    controller,
    startVoice,
    toggleLocalTurn,
    toggleSession,
    advance: (ms: number) => { clock += ms; },
    get snapshot() { return current; },
  };
}

describe('createDesktopVoiceShortcutController', () => {
  it('starts voice when it is off and keeps listening after a tap', async () => {
    const h = harness(snapshot({ status: 'disconnected', mode: 'idle', sessionId: null, adapterId: null, canStop: false }));

    await h.controller.pressed();
    h.advance(120);
    await h.controller.released();

    expect(h.startVoice).toHaveBeenCalledTimes(1);
    expect(h.toggleLocalTurn).not.toHaveBeenCalled();
    expect(h.snapshot.mode).toBe('listening');
  });

  it('sends what was said when the shortcut is held and released', async () => {
    const h = harness(snapshot({ mode: 'idle' }));

    await h.controller.pressed();
    h.advance(900);
    await h.controller.released();

    expect(h.toggleLocalTurn).toHaveBeenNthCalledWith(1, 'voice-1');
    expect(h.toggleLocalTurn).toHaveBeenNthCalledWith(2, 'voice-1');
    expect(h.snapshot.mode).toBe('thinking');
  });

  it('stops listening on the next tap after a tap opened the mic', async () => {
    const h = harness(snapshot({ mode: 'idle' }));

    await h.controller.pressed();
    h.advance(100);
    await h.controller.released();
    h.advance(3_000);
    await h.controller.pressed();
    h.advance(100);
    await h.controller.released();

    expect(h.toggleLocalTurn).toHaveBeenCalledTimes(2);
    expect(h.snapshot.mode).toBe('thinking');
  });

  it('interrupts a spoken reply and records while held', async () => {
    const h = harness(snapshot({ mode: 'speaking' }));

    await h.controller.pressed();
    h.advance(1_200);
    await h.controller.released();

    expect(h.toggleLocalTurn).toHaveBeenCalledTimes(2);
    expect(h.snapshot.mode).toBe('thinking');
  });

  it.each(['transcribing', 'thinking'] as const)('ignores the shortcut while a turn is %s', async (mode) => {
    const h = harness(snapshot({ mode }));

    await h.controller.pressed();
    h.advance(1_000);
    await h.controller.released();

    expect(h.toggleLocalTurn).not.toHaveBeenCalled();
    expect(h.startVoice).not.toHaveBeenCalled();
  });

  it('treats repeated key-down events from a held key as one press', async () => {
    const h = harness(snapshot({ mode: 'idle' }));

    await h.controller.pressed();
    await h.controller.pressed();
    await h.controller.pressed();
    h.advance(900);
    await h.controller.released();

    expect(h.toggleLocalTurn).toHaveBeenCalledTimes(2);
  });

  it('toggles a realtime voice session instead of recording turns', async () => {
    const h = harness(snapshot({ adapterId: 'realtime_elevenlabs', mode: 'listening' }));

    await h.controller.pressed();
    h.advance(900);
    await h.controller.released();

    expect(h.toggleSession).toHaveBeenCalledExactlyOnceWith('voice-1');
    expect(h.toggleLocalTurn).not.toHaveBeenCalled();
  });
});
