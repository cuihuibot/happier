import { Platform } from 'react-native';

import { voiceDiagnostic } from '@/voice/runtime/voiceDiagnostic';

let cachedWebAudioContext: any | null = null;
let outputRouteEpoch = 0;
let cachedContextEpoch = -1;
let routeWatchersInstalled = false;

/** Timers do not run while the computer sleeps, so a long gap between ticks means it slept. */
const WAKE_CHECK_INTERVAL_MS = 5_000;
const WAKE_GAP_MS = 30_000;
const STALE_CONTEXT_CLOSE_DELAY_MS = 60_000;
/**
 * WebKit renders every AudioContext of a page with the same channel count and sample rate through one shared
 * hardware output (SharedAudioDestination), kept alive while any such context exists. A replacement context at
 * the same rate would reuse the stale output, so each replacement uses a different rate than the one before.
 */
const REPLACEMENT_SAMPLE_RATES = [44_100, 32_000, 48_000] as const;

function getWebAudioContextCtor(): any | null {
  return (globalThis as any).AudioContext ?? (globalThis as any).webkitAudioContext ?? null;
}

let pendingRouteChangeReason: string | null = null;

function markOutputRouteChanged(reason: string): void {
  outputRouteEpoch += 1;
  pendingRouteChangeReason = reason;
}

/**
 * On macOS WebKit a long-lived AudioContext can keep "playing" after a sleep/wake or an output device change
 * (for example AirPods switching) while nothing reaches the speakers; replies were rendered and timed but silent.
 * Watch for both and give the next playback a fresh context.
 */
function installOutputRouteWatchers(): void {
  if (routeWatchersInstalled) return;
  routeWatchersInstalled = true;
  try {
    (globalThis as any).navigator?.mediaDevices?.addEventListener?.('devicechange', () => markOutputRouteChanged('devicechange'));
  } catch {
    // ignore
  }
  let lastTickAt = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    if (now - lastTickAt > WAKE_GAP_MS) markOutputRouteChanged('wake');
    lastTickAt = now;
  }, WAKE_CHECK_INTERVAL_MS);
  (timer as any)?.unref?.();
}

export function getOrCreateWebAudioContext(): any | null {
  if (Platform.OS !== 'web') return null;
  const Ctor = getWebAudioContextCtor();
  if (typeof Ctor !== 'function') return null;
  installOutputRouteWatchers();
  if (cachedWebAudioContext && cachedContextEpoch === outputRouteEpoch) return cachedWebAudioContext;
  if (cachedWebAudioContext) {
    // A clip may still be finishing on the old context; closing it now could suppress its end event and
    // leave the reply waiting. Release it once any single clip has had time to end.
    const stale = cachedWebAudioContext;
    cachedWebAudioContext = null;
    const closeTimer = setTimeout(() => {
      try {
        void stale.close?.()?.catch?.(() => {});
      } catch {
        // ignore
      }
    }, STALE_CONTEXT_CLOSE_DELAY_MS);
    (closeTimer as any)?.unref?.();
  }
  const sampleRate = outputRouteEpoch === 0
    ? undefined
    : REPLACEMENT_SAMPLE_RATES[(outputRouteEpoch - 1) % REPLACEMENT_SAMPLE_RATES.length];
  try {
    cachedWebAudioContext = sampleRate === undefined ? new Ctor() : new Ctor({ sampleRate });
    cachedContextEpoch = outputRouteEpoch;
    if (sampleRate !== undefined) {
      voiceDiagnostic('audio.contextReplaced', { reason: pendingRouteChangeReason, sampleRate });
      pendingRouteChangeReason = null;
    }
  } catch {
    try {
      cachedWebAudioContext = new Ctor();
      cachedContextEpoch = outputRouteEpoch;
    } catch {
      cachedWebAudioContext = null;
    }
  }
  return cachedWebAudioContext;
}

// Call this from a direct user gesture (e.g. button press) before doing async work.
// This is important because browsers may block audio output unless a user gesture
// has "unlocked" audio playback.
export function primeWebAudioPlayback(): void {
  if (Platform.OS !== 'web') return;
  const ctx = getOrCreateWebAudioContext();
  if (!ctx) return;

  try {
    void ctx.resume?.();
  } catch {
    // ignore
  }

  // Best-effort: play a tiny silent buffer to prime the audio graph.
  try {
    const buffer = ctx.createBuffer?.(1, 1, 22050);
    const source = ctx.createBufferSource?.();
    if (!buffer || !source) return;
    source.buffer = buffer;
    source.connect?.(ctx.destination);
    source.start?.(0);
    source.disconnect?.();
  } catch {
    // ignore
  }
}


const DUCKED_GAIN = 0.2;
let playbackGain: any | null = null;
let playbackGainContext: any | null = null;

/** Where local voice playback connects: a shared gain node so barge-in can dip the reply volume. */
export function getWebPlaybackOutput(ctx: any): any {
  if (typeof ctx?.createGain !== 'function') return ctx.destination;
  if (!playbackGain || playbackGainContext !== ctx) {
    playbackGain = ctx.createGain();
    playbackGain.connect(ctx.destination);
    playbackGainContext = ctx;
  }
  return playbackGain;
}

export function setWebPlaybackDucked(ducked: boolean): void {
  const gain = playbackGain?.gain;
  if (!gain) return;
  const target = ducked ? DUCKED_GAIN : 1;
  const now = playbackGainContext?.currentTime ?? 0;
  try {
    gain.cancelScheduledValues?.(now);
    gain.setTargetAtTime(target, now, 0.04);
  } catch {
    gain.value = target;
  }
}
