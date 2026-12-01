import type { TurnEndpointPolicy } from './TurnEndpointDetector';

export type EnergyEndpointDetector = Readonly<{
  /** Feeds raw mono samples; fires `onEndpoint` at most once per detector. */
  push: (samples: Float32Array, sampleRate: number) => void;
  /** True once any frame counted as speech. */
  heardSpeech: () => boolean;
}>;

const FRAME_MS = 20;
const MIN_THRESHOLD = 0.006;
const MAX_THRESHOLD = 0.08;
const NOISE_FLOOR_FACTOR = 2.5;
// Speech must also reach this fraction of the recent speech peak, so loud steady noise
// (cafés, fans) that sits near the floor still counts as silence between utterances.
const PEAK_FRACTION = 0.25;
const PEAK_DECAY_PER_FRAME = 0.995;
const FLOOR_WINDOW_FRAMES = 150;
const FLOOR_PERCENTILE = 0.2;
// Safety net: end a turn that never falls quiet enough instead of recording forever.
const MAX_TURN_MS = 30_000;
// Ignore the first frames so mic/processing warm-up is not mistaken for speech or noise floor.
const WARMUP_MS = 100;

/**
 * Hands-free end-of-turn for recorder-based STT (no live recognizer): energy VAD with an adaptive
 * noise floor (low percentile of the last 3 s) and a speech-peak-relative threshold.
 * Fires once speech totalled `minSpeechMs` and was followed by `silenceMs` of quiet.
 */
export function createEnergyEndpointDetector(params: Readonly<{
  policy: TurnEndpointPolicy;
  onEndpoint: () => void;
}>): EnergyEndpointDetector {
  const minSpeechMs = Math.max(FRAME_MS, params.policy.minSpeechMs);
  const silenceMs = Math.max(FRAME_MS * 5, params.policy.silenceMs);
  const history: number[] = [];
  let peak = 0;
  let elapsedMs = 0;
  // The turn limit starts with the user's speech; hands-free can wait silently for any length of time.
  let turnMs = 0;
  let speechMs = 0;
  let trailingSilenceMs = 0;
  let fired = false;
  let pending = new Float32Array(0);

  const fire = () => {
    fired = true;
    params.onEndpoint();
  };

  const noiseFloor = () => {
    const sorted = [...history].sort((a, b) => a - b);
    return sorted[Math.floor((sorted.length - 1) * FLOOR_PERCENTILE)] ?? 0;
  };

  const observeFrame = (rms: number) => {
    elapsedMs += FRAME_MS;
    if (elapsedMs <= WARMUP_MS) return;
    history.push(rms);
    if (history.length > FLOOR_WINDOW_FRAMES) history.shift();
    peak = Math.max(rms, peak * PEAK_DECAY_PER_FRAME);
    const threshold = Math.min(
      MAX_THRESHOLD,
      Math.max(MIN_THRESHOLD, noiseFloor() * NOISE_FLOOR_FACTOR, peak * PEAK_FRACTION),
    );
    if (rms >= threshold) {
      speechMs += FRAME_MS;
      trailingSilenceMs = 0;
    } else if (speechMs > 0) {
      trailingSilenceMs += FRAME_MS;
    }
    if (fired || speechMs === 0) return;
    turnMs += FRAME_MS;
    if ((speechMs >= minSpeechMs && trailingSilenceMs >= silenceMs) || turnMs >= MAX_TURN_MS) fire();
  };

  return {
    heardSpeech: () => speechMs > 0,
    push(samples, sampleRate) {
      if (fired) return;
      const frameLength = Math.max(1, Math.round((sampleRate * FRAME_MS) / 1000));
      const buffer = new Float32Array(pending.length + samples.length);
      buffer.set(pending, 0);
      buffer.set(samples, pending.length);
      let offset = 0;
      for (; offset + frameLength <= buffer.length && !fired; offset += frameLength) {
        let sum = 0;
        for (let i = offset; i < offset + frameLength; i += 1) sum += buffer[i]! * buffer[i]!;
        observeFrame(Math.sqrt(sum / frameLength));
      }
      pending = buffer.slice(offset);
    },
  };
}
