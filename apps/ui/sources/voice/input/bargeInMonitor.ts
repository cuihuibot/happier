import type { BargeInHandlers } from './autoBargeIn';
import { createBargeInDetector } from './bargeInDetector';
import { loadSileroVad } from './sileroEndpointDetector';
import { resampleLinear } from './wavEncoding';

const VAD_RATE = 16_000;
const CHUNK = 512;

/**
 * Listens for the user talking over a reply. Unlike STT capture this mic keeps the browser's echo
 * cancellation on: it only has to tell the user's voice from the reply coming out of the speakers.
 */
export function startBargeInMonitor(handlers: BargeInHandlers): { stop: () => void } {
  let stopped = false;
  let stream: MediaStream | null = null;
  let context: AudioContext | null = null;
  let processor: ScriptProcessorNode | null = null;

  const release = () => {
    if (processor) processor.onaudioprocess = null;
    try { processor?.disconnect(); } catch { /* ignore */ }
    stream?.getTracks().forEach((track) => track.stop());
    if (context && context.state !== 'closed') void context.close().catch(() => {});
    processor = null;
    stream = null;
    context = null;
  };

  void (async () => {
    const model = await loadSileroVad();
    if (stopped) return;
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    if (stopped) return release();
    const Ctor = (globalThis as any).AudioContext ?? (globalThis as any).webkitAudioContext;
    context = new Ctor() as AudioContext;
    const source = context.createMediaStreamSource(stream);
    processor = context.createScriptProcessor(2048, 1, 1);
    const sink = context.createGain();
    sink.gain.value = 0;

    const detector = createBargeInDetector({
      onDuck: () => { if (!stopped) handlers.onDuck(); },
      onUnduck: () => { if (!stopped) handlers.onUnduck(); },
      onBargeIn: () => { if (!stopped) handlers.onBargeIn(); },
    });
    let pending = new Float32Array(0);
    let chain = Promise.resolve();
    const rate = context.sampleRate;
    processor.onaudioprocess = (event) => {
      if (stopped) return;
      const resampled = resampleLinear(new Float32Array(event.inputBuffer.getChannelData(0)), rate, VAD_RATE);
      const buffer = new Float32Array(pending.length + resampled.length);
      buffer.set(pending, 0);
      buffer.set(resampled, pending.length);
      const chunks: Float32Array[] = [];
      let offset = 0;
      for (; offset + CHUNK <= buffer.length; offset += CHUNK) chunks.push(buffer.slice(offset, offset + CHUNK));
      pending = buffer.slice(offset);
      chain = chain.then(async () => {
        for (const chunk of chunks) {
          if (stopped) return;
          detector.observe(await model.process(chunk));
        }
      }).catch(() => {});
    };
    source.connect(processor);
    processor.connect(sink);
    sink.connect(context.destination);
    await context.resume?.();
  })().catch((error) => {
    console.warn('[voice/barge-in] monitor unavailable', error instanceof Error ? error.message : error);
    release();
  });

  return {
    stop() {
      stopped = true;
      release();
    },
  };
}
