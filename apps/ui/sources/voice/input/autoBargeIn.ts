export type BargeInHandlers = Readonly<{
  onDuck: () => void;
  onUnduck: () => void;
  onBargeIn: () => void;
}>;

/**
 * Arms the barge-in monitor while a reply is speaking and tears it down when speaking ends, so the
 * echo-cancelled mic is open only during playback.
 */
export function installAutoBargeIn(deps: Readonly<{
  subscribe: (listener: () => void) => () => void;
  getState: () => Readonly<{ status: string; sessionId: string | null }>;
  isEnabled: () => boolean;
  startMonitor: (handlers: BargeInHandlers) => { stop: () => void };
  setDucked: (ducked: boolean) => void;
  bargeIn: (sessionId: string) => void;
}>): () => void {
  let monitor: { stop: () => void } | null = null;

  const disarm = () => {
    const current = monitor;
    monitor = null;
    current?.stop();
    deps.setDucked(false);
  };

  const sync = () => {
    const { status, sessionId } = deps.getState();
    if (status !== 'speaking' || !sessionId) {
      if (monitor) disarm();
      return;
    }
    if (monitor || !deps.isEnabled()) return;
    monitor = deps.startMonitor({
      onDuck: () => deps.setDucked(true),
      onUnduck: () => deps.setDucked(false),
      onBargeIn: () => {
        disarm();
        deps.bargeIn(sessionId);
      },
    });
  };

  const unsubscribe = deps.subscribe(sync);
  return () => {
    unsubscribe();
    disarm();
  };
}
