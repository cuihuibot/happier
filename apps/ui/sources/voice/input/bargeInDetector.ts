export type BargeInDetector = Readonly<{
  /** Feeds one Silero speech probability for a 32 ms chunk of 16 kHz audio. */
  observe: (probability: number) => void;
}>;

const CHUNK_MS = 32;
// Room noise (keyboard, chair, fan) often scores 0.5-0.6 on Silero; real speech sits well above 0.8.
const SPEECH_ON = 0.7;
const SPEECH_OFF = 0.4;
// Echo cancellation needs a moment to converge after playback starts; residual echo then looks like speech.
const WARMUP_MS = 320;
const ONSET_MS = 64;
// Continuous speech needed to interrupt; a speaker talking over the reply easily clears this, clicks do not.
const CONFIRM_MS = 700;
// Dips between syllables up to this long stay part of the same utterance; a longer gap starts the count over.
const GAP_TOLERANCE_MS = 160;
const RELEASE_MS = 400;

/**
 * Volume-dip barge-in: speech onset lowers the reply volume, sustained speech interrupts it, and a short
 * sound (cough, door) restores the volume. Fed by Silero on an echo-cancelled mic while a reply plays.
 */
export function createBargeInDetector(params: Readonly<{
  onDuck: () => void;
  onUnduck: () => void;
  onBargeIn: () => void;
}>): BargeInDetector {
  let elapsedMs = 0;
  let inSpeech = false;
  let runMs = 0;
  let speechMs = 0;
  let silenceMs = 0;
  let ducked = false;
  let fired = false;

  return {
    observe(probability) {
      if (fired) return;
      elapsedMs += CHUNK_MS;
      if (elapsedMs <= WARMUP_MS) return;
      inSpeech = inSpeech ? probability >= SPEECH_OFF : probability >= SPEECH_ON;

      if (inSpeech) {
        runMs += CHUNK_MS;
        silenceMs = 0;
        if (!ducked && runMs >= ONSET_MS) {
          ducked = true;
          speechMs = runMs;
          params.onDuck();
        } else if (ducked) {
          speechMs += CHUNK_MS;
        }
        if (ducked && speechMs >= CONFIRM_MS) {
          fired = true;
          params.onBargeIn();
        }
        return;
      }

      runMs = 0;
      if (!ducked) return;
      silenceMs += CHUNK_MS;
      if (silenceMs > GAP_TOLERANCE_MS) speechMs = 0;
      if (silenceMs >= RELEASE_MS) {
        ducked = false;
        speechMs = 0;
        silenceMs = 0;
        params.onUnduck();
      }
    },
  };
}
