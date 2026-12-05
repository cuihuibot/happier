export type BargeInHandlers = Readonly<{
  onDuck: () => void;
  onUnduck: () => void;
  onBargeIn: () => void;
}>;

export type BargeInMonitor = Readonly<{
  stop: () => void;
  /** 16 kHz audio heard so far (pre-roll plus everything since the barge-in). */
  takeAudio?: () => Float32Array;
}>;

/**
 * Arms the barge-in monitor while a reply is speaking and tears it down when speaking ends, so the
 * echo-cancelled mic is open only during playback. On barge-in the monitor stays open and is handed to
 * the interrupting turn, which keeps the words spoken before and during the switch to the recorder.
 */
export function installAutoBargeIn(deps: Readonly<{
  subscribe: (listener: () => void) => () => void;
  getState: () => Readonly<{ status: string; sessionId: string | null }>;
  isEnabled: () => boolean;
  startMonitor: (handlers: BargeInHandlers) => BargeInMonitor;
  setDucked: (ducked: boolean) => void;
  /** Takes ownership of the still-open monitor and must stop it once its audio is taken or unwanted. */
  bargeIn: (sessionId: string, monitor: BargeInMonitor) => void;
}>): () => void {
  let monitor: BargeInMonitor | null = null;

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
        const handedOver = monitor;
        monitor = null;
        deps.setDucked(false);
        if (handedOver) deps.bargeIn(sessionId, handedOver);
      },
    });
  };

  const unsubscribe = deps.subscribe(sync);
  return () => {
    unsubscribe();
    disarm();
  };
}
