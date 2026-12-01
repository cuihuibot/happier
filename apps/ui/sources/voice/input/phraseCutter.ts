const FRAME_SAMPLES = 320; // 20 ms at 16 kHz
const FRAME_MS = 20;
const PAUSE_MS = 300;
const MIN_PHRASE_MS = 1200;
const MIN_VOICED_MS = 500;
const TAIL_MS = 150;
const FLOOR_WINDOW_FRAMES = 500;

/** Streaming 4th-order Butterworth high-pass (same response as highPassRumble) that keeps state across chunks. */
function createStreamingHighPass(sampleRate: number, cutoffHz = 100): (input: Float32Array) => Float32Array {
  const sections = [0.5412, 1.3066].map((q) => {
    const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
    const alpha = Math.sin(w0) / (2 * q);
    const cos = Math.cos(w0);
    const a0 = 1 + alpha;
    return {
      b0: (1 + cos) / 2 / a0,
      b1: -(1 + cos) / a0,
      a1: (-2 * cos) / a0,
      a2: (1 - alpha) / a0,
      x1: 0, x2: 0, y1: 0, y2: 0,
    };
  });
  return (input) => {
    let out = input;
    for (const s of sections) {
      const src = out;
      out = new Float32Array(src.length);
      for (let i = 0; i < src.length; i += 1) {
        const x = src[i]!;
        const y = s.b0 * x + s.b1 * s.x1 + s.b0 * s.x2 - s.a1 * s.y1 - s.a2 * s.y2;
        s.x2 = s.x1; s.x1 = x; s.y2 = s.y1; s.y1 = y;
        out[i] = y;
      }
    }
    return out;
  };
}

export type PhraseCutter = {
  /** 16 kHz mono samples, in capture order. */
  push(samples: Float32Array): void;
  /** Emits the phrase still open at the end of the recording. */
  finish(): void;
};

/**
 * Splits live 16 kHz audio into phrases at natural pauses so each phrase can be transcribed on its own.
 * Phrase-level speech-to-text keeps opening words and language switches that a whole-recording pass drops.
 */
export function createPhraseCutter(opts: Readonly<{ onPhrase: (samples: Float32Array) => void }>): PhraseCutter {
  const highPass = createStreamingHighPass(16_000);
  let pending = new Float32Array(0); // samples from cutAt to total
  let cutAt = 0;
  let total = 0;
  const rms: number[] = [];
  let peak = 0;
  let threshold = 1;
  let speechStart = -1;
  let lastVoiced = -1;

  const voicedMs = (from: number, to: number) => {
    let frames = 0;
    for (let i = Math.floor(from / FRAME_SAMPLES); i < Math.min(rms.length, Math.ceil(to / FRAME_SAMPLES)); i += 1) {
      if (rms[i]! > threshold) frames += 1;
    }
    return frames * FRAME_MS;
  };

  const finalize = (end: number) => {
    const segment = pending.slice(0, end - cutAt);
    const voiced = voicedMs(cutAt, end);
    pending = pending.slice(end - cutAt);
    cutAt = end;
    speechStart = -1;
    // Breaths and background noise make Whisper invent text, so short voiced stretches are dropped.
    if (voiced >= MIN_VOICED_MS) opts.onPhrase(segment);
  };

  return {
    push(samples) {
      const filtered = highPass(samples);
      const grown = new Float32Array(pending.length + filtered.length);
      grown.set(pending);
      grown.set(filtered, pending.length);
      pending = grown;
      total += filtered.length;

      while ((rms.length + 1) * FRAME_SAMPLES <= total) {
        const start = rms.length * FRAME_SAMPLES - cutAt;
        let energy = 0;
        for (let i = start; i < start + FRAME_SAMPLES; i += 1) {
          const v = pending[i]!;
          energy += v * v;
          peak = Math.max(peak, Math.abs(v));
        }
        rms.push(Math.sqrt(energy / FRAME_SAMPLES));
      }
      const last = rms.length - 1;
      if (last < 0) return;

      const recent = rms.slice(-FLOOR_WINDOW_FRAMES).sort((a, b) => a - b);
      const floor = recent[Math.floor(recent.length / 10)] ?? 0;
      threshold = Math.max(floor * 4, peak * 0.025, 0.0005);

      for (let i = Math.max(Math.floor(cutAt / FRAME_SAMPLES), lastVoiced + 1); i <= last; i += 1) {
        if (rms[i]! > threshold) {
          if (speechStart < 0) speechStart = i;
          lastVoiced = i;
        }
      }
      if (
        speechStart >= 0
        && (last - lastVoiced) * FRAME_MS >= PAUSE_MS
        && (lastVoiced - speechStart) * FRAME_MS >= MIN_PHRASE_MS
      ) {
        finalize(Math.min(total, Math.round((lastVoiced + 1) * FRAME_SAMPLES + (TAIL_MS / FRAME_MS) * FRAME_SAMPLES)));
      }
    },

    finish() {
      if (speechStart >= 0 && total > cutAt) finalize(total);
    },
  };
}
