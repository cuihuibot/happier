import { describe, expect, it, vi } from 'vitest';

import { installAutoBargeIn } from './autoBargeIn';

function setup(opts: { enabled?: boolean } = {}) {
  let state = { status: 'idle', sessionId: null as string | null };
  const listeners = new Set<() => void>();
  const monitors: Array<{ handlers: any; stop: ReturnType<typeof vi.fn> }> = [];
  const duck = vi.fn();
  const bargeIn = vi.fn();
  installAutoBargeIn({
    subscribe: (l) => { listeners.add(l); return () => listeners.delete(l); },
    getState: () => state,
    isEnabled: () => opts.enabled !== false,
    startMonitor: (handlers) => {
      const monitor = { handlers, stop: vi.fn() };
      monitors.push(monitor);
      return monitor;
    },
    setDucked: duck,
    bargeIn,
  });
  const set = (status: string, sessionId: string | null = 's1') => {
    state = { status, sessionId };
    for (const l of listeners) l();
  };
  return { set, monitors, duck, bargeIn };
}

describe('installAutoBargeIn', () => {
  it('listens only while a reply is speaking', () => {
    const { set, monitors } = setup();
    set('sending');
    expect(monitors).toHaveLength(0);
    set('speaking');
    set('speaking');
    expect(monitors).toHaveLength(1);
    set('idle');
    expect(monitors[0]!.stop).toHaveBeenCalled();
  });

  it('dips the reply volume on speech onset and restores it when the reply ends', () => {
    const { set, monitors, duck } = setup();
    set('speaking');
    monitors[0]!.handlers.onDuck();
    expect(duck).toHaveBeenLastCalledWith(true);
    set('idle');
    expect(duck).toHaveBeenLastCalledWith(false);
  });

  it('interrupts the speaking session and hands it the still-open monitor so the first words are kept', () => {
    const { set, monitors, bargeIn, duck } = setup();
    set('speaking', 's7');
    monitors[0]!.handlers.onBargeIn();
    expect(bargeIn).toHaveBeenCalledWith('s7', monitors[0]);
    expect(duck).toHaveBeenLastCalledWith(false);
    set('idle');
    expect(monitors[0]!.stop).not.toHaveBeenCalled();
  });

  it('does nothing when barge-in is disabled', () => {
    const { set, monitors } = setup({ enabled: false });
    set('speaking');
    expect(monitors).toHaveLength(0);
  });
});
