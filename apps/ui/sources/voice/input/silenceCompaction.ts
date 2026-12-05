export type SilenceCompactionOptions = Readonly<{
  frameMs?: number;
  /** Audio kept before the first and after the last speech frame so word edges are not clipped. */
  edgePaddingMs?: number;
  /** Interior pauses longer than this are shortened. */
  maxPauseMs?: number;
  /** Length an over-long interior pause is shortened to. */
  keptPauseMs?: number;
  /** Recordings with less detected speech than this are treated as empty. */
  minSpeechMs?: number;
  /** Lower and upper bounds for the adaptive speech threshold (frame RMS, full scale = 1). */
  minThreshold?: number;
  maxThreshold?: number;
  /** Speech threshold as a multiple of the estimated noise floor. */
  noiseFloorFactor?: number;
}>;

const DEFAULTS = {
  frameMs: 20,
  edgePaddingMs: 300,
  maxPauseMs: 1_500,
  keptPauseMs: 500,
  minSpeechMs: 100,
  minThreshold: 0.004,
  maxThreshold: 0.02,
  noiseFloorFactor: 3,
} as const;

/**
 * Trims leading/trailing silence and shortens long interior pauses.
 * Whisper tends to hallucinate text (e.g. "subscribe to the channel") over silence, and silence also
 * costs transcription time. Returns an empty array when no speech is detected.
 */
export function compactSilence(samples: Float32Array, sampleRate: number, options?: SilenceCompactionOptions): Float32Array {
  const opts = { ...DEFAULTS, ...options };
  const frameLength = Math.max(1, Math.round((sampleRate * opts.frameMs) / 1000));
  const frameCount = Math.ceil(samples.length / frameLength);
  if (frameCount === 0) return samples;

  const rms = new Float32Array(frameCount);
  for (let frame = 0; frame < frameCount; frame += 1) {
    const start = frame * frameLength;
    const end = Math.min(samples.length, start + frameLength);
    let sum = 0;
    for (let i = start; i < end; i += 1) sum += samples[i]! * samples[i]!;
    rms[frame] = Math.sqrt(sum / (end - start));
  }

  const sorted = Array.from(rms).sort((a, b) => a - b);
  const noiseFloor = sorted[Math.floor((sorted.length - 1) * 0.1)] ?? 0;
  const threshold = Math.min(opts.maxThreshold, Math.max(opts.minThreshold, noiseFloor * opts.noiseFloorFactor));

  let firstSpeech = -1;
  let lastSpeech = -1;
  let speechFrames = 0;
  const isSpeech = new Uint8Array(frameCount);
  for (let frame = 0; frame < frameCount; frame += 1) {
    if (rms[frame]! < threshold) continue;
    isSpeech[frame] = 1;
    speechFrames += 1;
    if (firstSpeech < 0) firstSpeech = frame;
    lastSpeech = frame;
  }
  if (speechFrames * opts.frameMs < opts.minSpeechMs) return new Float32Array(0);

  const toFrames = (ms: number) => Math.round(ms / opts.frameMs);
  const paddingFrames = toFrames(opts.edgePaddingMs);
  const maxPauseFrames = toFrames(opts.maxPauseMs);
  const keptHeadFrames = Math.floor(toFrames(opts.keptPauseMs) / 2);
  const keptTailFrames = toFrames(opts.keptPauseMs) - keptHeadFrames;

  // Frame ranges [start, end) to keep, in order.
  const ranges: Array<[number, number]> = [];
  let rangeStart = Math.max(0, firstSpeech - paddingFrames);
  let frame = firstSpeech;
  while (frame <= lastSpeech) {
    if (isSpeech[frame]) {
      frame += 1;
      continue;
    }
    let pauseEnd = frame;
    while (pauseEnd <= lastSpeech && !isSpeech[pauseEnd]) pauseEnd += 1;
    if (pauseEnd - frame > maxPauseFrames) {
      ranges.push([rangeStart, frame + keptHeadFrames]);
      rangeStart = pauseEnd - keptTailFrames;
    }
    frame = pauseEnd;
  }
  ranges.push([rangeStart, Math.min(frameCount, lastSpeech + 1 + paddingFrames)]);

  const sampleRanges = ranges.map(([start, end]) => [
    start * frameLength,
    Math.min(samples.length, end * frameLength),
  ] as const);
  const total = sampleRanges.reduce((sum, [start, end]) => sum + (end - start), 0);
  if (total === samples.length) return samples;

  const output = new Float32Array(total);
  let offset = 0;
  for (const [start, end] of sampleRanges) {
    output.set(samples.subarray(start, end), offset);
    offset += end - start;
  }
  return output;
}
