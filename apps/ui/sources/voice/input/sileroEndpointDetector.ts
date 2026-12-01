import { createEnergyEndpointDetector, type EnergyEndpointDetector } from './energyEndpointDetector';
import type { TurnEndpointPolicy } from './TurnEndpointDetector';
import { resampleLinear } from './wavEncoding';

export type VadModel = Readonly<{
  /** Speech probability (0–1) for one 512-sample chunk of 16 kHz mono audio. */
  process: (chunk: Float32Array) => Promise<number>;
}>;

export type SileroEndpointDetector = EnergyEndpointDetector & Readonly<{
  stop: () => void;
  /** Resolves once all pushed audio has been classified (for tests). */
  idle: () => Promise<void>;
}>;

const VAD_RATE = 16_000;
const CHUNK = 512;
const CHUNK_MS = (CHUNK / VAD_RATE) * 1000;
const SPEECH_ON = 0.5;
const SPEECH_OFF = 0.35;
// Silero is not fooled by noise bursts, so short replies ("yes", "ok") must still end the turn even when the
// stored minSpeechMs was tuned for the noisier energy detector.
const MAX_MIN_SPEECH_MS = 300;
const MAX_TURN_MS = 30_000;

const ORT_BASE = '/vendor/kokoro/onnxruntime-web/';
const SILERO_MODEL_URL = '/vendor/silero/silero_vad.onnx';

let cachedModel: Promise<() => VadModel> | null = null;

/** Loads Silero VAD v5 via the onnxruntime-web build vendored for Kokoro; each call gets fresh recurrent state. */
export async function loadSileroVad(): Promise<VadModel> {
  cachedModel ??= (async () => {
    const ortUrl = `${ORT_BASE}ort.wasm.min.mjs`;
    const ort = await import(/* @metro-ignore */ ortUrl);
    ort.env.wasm.wasmPaths = ORT_BASE;
    ort.env.wasm.numThreads = 1;
    const session = await ort.InferenceSession.create(SILERO_MODEL_URL);
    const sr = new ort.Tensor('int64', BigInt64Array.from([BigInt(VAD_RATE)]), []);
    return () => {
      let state = new ort.Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
      let context = new Float32Array(64);
      return {
        async process(chunk: Float32Array) {
          const input = new Float32Array(64 + CHUNK);
          input.set(context, 0);
          input.set(chunk, 64);
          context = chunk.slice(CHUNK - 64);
          const out = await session.run({ input: new ort.Tensor('float32', input, [1, input.length]), state, sr });
          state = out.stateN;
          return Number(out.output.data[0]);
        },
      };
    };
  })().catch((error) => {
    cachedModel = null;
    throw error;
  });
  return (await cachedModel)();
}

/**
 * Hands-free end-of-turn using Silero VAD. Energy VAD treats steady background noise (cafés, fans, raw mic
 * without browser noise suppression) as speech and never sees the trailing silence; Silero separates them.
 * Falls back to the energy detector if the model cannot load.
 */
export function createSileroEndpointDetector(params: Readonly<{
  policy: TurnEndpointPolicy;
  onEndpoint: () => void;
  loadModel?: () => Promise<VadModel>;
}>): SileroEndpointDetector {
  const minSpeechMs = Math.min(MAX_MIN_SPEECH_MS, Math.max(CHUNK_MS, params.policy.minSpeechMs));
  const silenceMs = Math.max(CHUNK_MS * 3, params.policy.silenceMs);
  let fired = false;
  let mode: 'loading' | 'silero' | 'energy' = 'loading';
  let energyFired = false;
  let model: VadModel | null = null;
  let pending = new Float32Array(0);
  let inSpeech = false;
  let speechMs = 0;
  let trailingSilenceMs = 0;
  // The turn limit starts with the user's speech; hands-free can wait silently for any length of time.
  let turnMs = 0;

  const fire = () => {
    if (fired) return;
    fired = true;
    params.onEndpoint();
  };

  const energy = createEnergyEndpointDetector({
    policy: params.policy,
    onEndpoint: () => {
      energyFired = true;
      if (mode === 'energy') fire();
    },
  });

  let chain: Promise<void> = (params.loadModel ?? loadSileroVad)().then(
    (loaded) => {
      if (fired) return;
      model = loaded;
      mode = 'silero';
    },
    () => {
      mode = 'energy';
      if (energyFired) fire();
    },
  );

  const observe = (probability: number) => {
    inSpeech = inSpeech ? probability >= SPEECH_OFF : probability >= SPEECH_ON;
    if (inSpeech) {
      speechMs += CHUNK_MS;
      trailingSilenceMs = 0;
    } else if (speechMs > 0) {
      trailingSilenceMs += CHUNK_MS;
    }
    if (speechMs === 0) return;
    turnMs += CHUNK_MS;
    if ((speechMs >= minSpeechMs && trailingSilenceMs >= silenceMs) || turnMs >= MAX_TURN_MS) fire();
  };

  return {
    // While the model loads, the energy detector is the only opinion; keep everything until it decides.
    heardSpeech: () => (mode === 'silero' ? speechMs > 0 : mode === 'energy' ? energy.heardSpeech() : true),
    push(samples, sampleRate) {
      if (fired) return;
      if (mode !== 'silero') energy.push(samples, sampleRate);
      if (mode === 'energy') return;
      const resampled = resampleLinear(samples, sampleRate, VAD_RATE);
      const buffer = new Float32Array(pending.length + resampled.length);
      buffer.set(pending, 0);
      buffer.set(resampled, pending.length);
      const chunks: Float32Array[] = [];
      let offset = 0;
      for (; offset + CHUNK <= buffer.length; offset += CHUNK) chunks.push(buffer.slice(offset, offset + CHUNK));
      pending = buffer.slice(offset);
      if (chunks.length === 0) return;
      chain = chain.then(async () => {
        for (const chunk of chunks) {
          if (fired || !model) return;
          observe(await model.process(chunk));
        }
      }).catch(() => {
        mode = 'energy';
      });
    },
    stop() {
      fired = true;
      model = null;
      pending = new Float32Array(0);
    },
    idle: () => chain,
  };
}
