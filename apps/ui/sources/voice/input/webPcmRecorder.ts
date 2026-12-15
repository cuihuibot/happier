import { encodeMonoPcm16Wav, highPassRumble, normalizePeak, resampleLinear } from './wavEncoding';
import { compactSilence } from './silenceCompaction';
import { createSileroEndpointDetector, type VadModel } from './sileroEndpointDetector';
import { createPhraseCutter } from './phraseCutter';
import type { TurnEndpointPolicy } from './TurnEndpointDetector';
import { getUserMediaWithDeviceFallback } from './getUserMediaWithDeviceFallback';

const STT_SAMPLE_RATE = 16_000;
const PROCESSOR_BUFFER_SIZE = 4096;

export type WebPcmRecorder = {
  readonly uri: string | null;
  prepareToRecordAsync(): Promise<void>;
  prependAudio(samples: Float32Array): void;
  record(): void;
  stop(): Promise<void>;
  /** Hands-free: whether the user has started speaking in this recording. */
  heardSpeech(): boolean;
};

const IDLE_KEEP_SECONDS = 3;

type AudioContextCtor = new () => AudioContext;

function resolveAudioContextCtor(): AudioContextCtor | null {
  const scope = globalThis as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

export function isWebPcmRecordingSupported(): boolean {
  const mediaDevices = (globalThis as { navigator?: Navigator }).navigator?.mediaDevices;
  return typeof mediaDevices?.getUserMedia === 'function' && resolveAudioContextCtor() !== null;
}

/**
 * Captures raw PCM through WebAudio and produces a 16 kHz mono WAV blob URL.
 * WKWebView's MediaRecorder WebM/Opus output drops packets, which garbles audio sent to Whisper.
 */
export function createWebPcmRecorder(opts?: Readonly<{
  firstFrameTimeoutMs?: number;
  /** Hands-free: called once when speech is followed by the policy's silence. */
  endpointing?: Readonly<{ policy: TurnEndpointPolicy; onEndpoint: () => void; loadVadModel?: () => Promise<VadModel> }>;
  /** Receives 16 kHz phrases cut at natural pauses while recording, plus the open phrase at stop. */
  onPhrase?: (samples: Float32Array) => void;
  /**
   * Capture through the browser's voice processing. Used right after the barge-in monitor: WebKit's
   * shared capture unit leaves raw capture opened just after an echo-cancelled one about 7x quieter.
   */
  echoCancellation?: boolean;
}>): WebPcmRecorder {
  const processed = opts?.echoCancellation === true;
  const firstFrameTimeoutMs = opts?.firstFrameTimeoutMs ?? 2_000;
  const endpointDetector = opts?.endpointing
    ? createSileroEndpointDetector({
        policy: opts.endpointing.policy,
        onEndpoint: opts.endpointing.onEndpoint,
        ...(opts.endpointing.loadVadModel ? { loadModel: opts.endpointing.loadVadModel } : {}),
      })
    : null;
  const onPhrase = opts?.onPhrase;
  // Hands-free hears background sound while it waits; only phrases after the user starts speaking are theirs.
  const phraseCutter = onPhrase
    ? createPhraseCutter({ onPhrase: (samples) => { if (!endpointDetector || endpointDetector.heardSpeech()) onPhrase(samples); } })
    : null;
  let stream: MediaStream | null = null;
  let context: AudioContext | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let processor: ScriptProcessorNode | null = null;
  let sink: GainNode | null = null;
  let recording = false;
  let released = false;
  let uri: string | null = null;
  let leadIn: Float32Array | null = null;
  const chunks: Float32Array[] = [];
  // Hands-free waits with the mic open; until speech starts, only a short lead-in is worth uploading.
  // Otherwise a long wait becomes a long silent clip that Whisper spends seconds on (or hallucinates over).
  const dropIdleAudio = (sampleRate: number) => {
    const keep = Math.round(sampleRate * IDLE_KEEP_SECONDS);
    let total = 0;
    for (const chunk of chunks) total += chunk.length;
    while (chunks.length > 1 && total - chunks[0]!.length >= keep) total -= chunks.shift()!.length;
  };

  const release = async () => {
    if (released) return;
    released = true;
    recording = false;
    endpointDetector?.stop();
    if (processor) processor.onaudioprocess = null;
    try { source?.disconnect(); } catch { /* best-effort */ }
    try { processor?.disconnect(); } catch { /* best-effort */ }
    try { sink?.disconnect(); } catch { /* best-effort */ }
    stream?.getTracks().forEach((track) => track.stop());
    if (context && context.state !== 'closed') {
      await context.close().catch(() => {});
    }
  };

  return {
    get uri() {
      return uri;
    },

    async prepareToRecordAsync() {
      const Ctor = resolveAudioContextCtor();
      if (!Ctor) throw new Error('web_pcm_recording_unsupported');
      // Raw capture by default: on macOS, WebKit routes echo cancellation through Apple's voice-processing unit
      // (Voice Isolation), which strips 2–4 kHz consonant energy and wrecks STT in noisy rooms.
      // The mic is never open during TTS playback (hands-free re-arms after the reply; barge-in stops
      // playback first) and the STT server denoises, so the browser DSP only hurts accuracy here.
      stream = await getUserMediaWithDeviceFallback(
        { channelCount: 1, echoCancellation: processed, noiseSuppression: processed, autoGainControl: processed },
      );
      try {
        context = new Ctor();
        source = context.createMediaStreamSource(stream);
        processor = context.createScriptProcessor(PROCESSOR_BUFFER_SIZE, 1, 1);
        // WebKit only runs a ScriptProcessor that reaches the destination; a muted gain keeps it silent.
        sink = context.createGain();
        sink.gain.value = 0;

        let resolveFirstFrame: (() => void) | null = null;
        const firstFrame = new Promise<void>((resolve) => { resolveFirstFrame = resolve; });
        processor.onaudioprocess = (event: AudioProcessingEvent) => {
          resolveFirstFrame?.();
          resolveFirstFrame = null;
          if (!recording) return;
          const input = event.inputBuffer;
          const first = input.getChannelData(0);
          const sampleRate = context?.sampleRate ?? STT_SAMPLE_RATE;
          let mono: Float32Array;
          if (input.numberOfChannels <= 1) {
            mono = new Float32Array(first);
          } else {
            mono = new Float32Array(first.length);
            for (let channel = 0; channel < input.numberOfChannels; channel += 1) {
              const data = input.getChannelData(channel);
              for (let i = 0; i < mono.length; i += 1) mono[i]! += data[i]! / input.numberOfChannels;
            }
          }
          chunks.push(mono);
          endpointDetector?.push(mono, sampleRate);
          phraseCutter?.push(resampleLinear(mono, sampleRate, STT_SAMPLE_RATE));
          if (endpointDetector && !endpointDetector.heardSpeech()) dropIdleAudio(sampleRate);
        };

        source.connect(processor);
        processor.connect(sink);
        sink.connect(context.destination);
        await context.resume?.();

        // Report readiness only once audio actually flows so the first spoken word is captured.
        let timer: ReturnType<typeof setTimeout> | null = null;
        await Promise.race([
          firstFrame,
          new Promise<void>((resolve) => { timer = setTimeout(resolve, firstFrameTimeoutMs); }),
        ]);
        if (timer) clearTimeout(timer);
      } catch (error) {
        await release();
        throw error;
      }
    },

    /** 16 kHz audio heard before this recorder opened (a barge-in hand-off); call before record(). */
    prependAudio(samples: Float32Array) {
      if (released || recording || samples.length === 0) return;
      leadIn = samples;
      endpointDetector?.push(samples, STT_SAMPLE_RATE);
      phraseCutter?.push(samples);
    },

    record() {
      if (!released) recording = true;
    },

    heardSpeech() {
      return leadIn !== null || (endpointDetector ? endpointDetector.heardSpeech() : true);
    },

    async stop() {
      const sampleRate = context?.sampleRate ?? STT_SAMPLE_RATE;
      const hadRecording = recording || chunks.length > 0 || leadIn !== null;
      await release();
      if (!hadRecording) return;
      phraseCutter?.finish();

      const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
      const samples = new Float32Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        samples.set(chunk, offset);
        offset += chunk.length;
      }
      chunks.length = 0;
      // Browser auto-gain is off (raw capture), so level the audio first: compaction's speech thresholds are
      // tuned for auto-gained levels and would otherwise discard quiet speech as silence. Rumble goes first so it
      // does not set the peak the gain is computed from.
      const recorded = resampleLinear(samples, sampleRate, STT_SAMPLE_RATE);
      const resampled = leadIn ? concatSamples(leadIn, recorded) : recorded;
      leadIn = null;
      const speech = compactSilence(normalizePeak(highPassRumble(resampled, STT_SAMPLE_RATE)), STT_SAMPLE_RATE);
      // Nothing to transcribe: leaving uri null skips STT instead of letting Whisper hallucinate over silence.
      if (speech.length === 0) return;
      const wav = encodeMonoPcm16Wav(speech, STT_SAMPLE_RATE);
      uri = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
    },
  };
}

function concatSamples(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
