import { playAudioBytesWithStopper } from '@/voice/output/playAudioBytesWithStopper';
import { createStoppableSpeech } from '@/voice/output/stoppableSpeech';
import { batchSpeechForSynthesis } from '@/voice/output/TtsChunker';
import type { VoicePlaybackStopperRegistrar } from '@/voice/runtime/VoicePlaybackController';

export async function speakBufferedSpeech(opts: {
  input: string;
  format: 'mp3' | 'wav';
  readAloudChunkChars?: number;
  maxInputUtf8Bytes?: number;
  registerPlaybackStopper: VoicePlaybackStopperRegistrar;
  fetchAudio: (input: string, signal: AbortSignal) => Promise<ArrayBuffer>;
}): Promise<void> {
  const speech = createStoppableSpeech(opts.registerPlaybackStopper);
  try {
    const batches = batchSpeechForSynthesis(opts.input, {
      maxInputUtf8Bytes: opts.maxInputUtf8Bytes,
      grouping: opts.readAloudChunkChars === undefined
        ? undefined
        : { maxChars: opts.readAloudChunkChars, mode: 'early-start' },
    });
    const request = (input: string) => {
      const pending = opts.fetchAudio(input, speech.signal);
      pending.catch(() => {});
      return pending;
    };
    let next = batches.length > 0 ? request(batches[0]) : null;
    for (let i = 0; i < batches.length; i += 1) {
      if (speech.signal.aborted || !next) return;
      const bytes = await next;
      if (speech.signal.aborted) return;
      // Synthesize the following chunk while this one plays so chunks play back to back.
      next = i + 1 < batches.length ? request(batches[i + 1]) : null;
      await playAudioBytesWithStopper({
        bytes,
        format: opts.format,
        registerPlaybackStopper: speech.registerPlayback,
      });
    }
  } catch (error) {
    if (!speech.signal.aborted) throw error;
  } finally {
    speech.dispose();
  }
}
