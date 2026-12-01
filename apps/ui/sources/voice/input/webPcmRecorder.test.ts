import { afterEach, describe, expect, it, vi } from 'vitest';

import { createWebPcmRecorder, isWebPcmRecordingSupported } from './webPcmRecorder';

type Processor = {
  onaudioprocess: ((event: any) => void) | null;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
};

function installFakeAudio(params: { sampleRate: number }) {
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] };
  const getUserMedia = vi.fn(async () => stream);
  const processors: Processor[] = [];
  const contexts: any[] = [];

  class FakeAudioContext {
    sampleRate = params.sampleRate;
    state = 'running';
    destination = {};
    close = vi.fn(async () => { this.state = 'closed'; });
    resume = vi.fn(async () => {});
    constructor() { contexts.push(this); }
    createMediaStreamSource() { return { connect: vi.fn(), disconnect: vi.fn() }; }
    createGain() { return { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }; }
    createScriptProcessor() {
      const processor: Processor = { onaudioprocess: null, connect: vi.fn(), disconnect: vi.fn() };
      processors.push(processor);
      return processor;
    }
  }

  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('AudioContext', FakeAudioContext);
  const createObjectURL = vi.fn((_blob: Blob) => 'blob:pcm-recording');
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL: vi.fn() });

  const emitFrame = async (samples: number[]) => {
    await vi.waitFor(() => expect(processors[0]?.onaudioprocess).toBeTypeOf('function'));
    const data = new Float32Array(samples);
    processors[0]?.onaudioprocess?.({ inputBuffer: { numberOfChannels: 1, getChannelData: () => data } });
  };

  return { track, getUserMedia, contexts, emitFrame, createObjectURL };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('webPcmRecorder', () => {
  it('reports support only when getUserMedia and AudioContext exist', () => {
    vi.stubGlobal('navigator', {});
    expect(isWebPcmRecordingSupported()).toBe(false);
    installFakeAudio({ sampleRate: 48_000 });
    expect(isWebPcmRecordingSupported()).toBe(true);
  });

  it('waits for the first audio frame before preparation resolves', async () => {
    const fake = installFakeAudio({ sampleRate: 16_000 });
    const recorder = createWebPcmRecorder({ firstFrameTimeoutMs: 5_000 });
    let prepared = false;
    const preparing = recorder.prepareToRecordAsync().then(() => { prepared = true; });
    await Promise.resolve();
    await Promise.resolve();
    expect(prepared).toBe(false);

    await fake.emitFrame([0, 0]);
    await preparing;
    expect(prepared).toBe(true);
    expect(fake.getUserMedia).toHaveBeenCalledWith({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  });

  it('captures through the browser voice processing when echo cancellation is requested', async () => {
    const fake = installFakeAudio({ sampleRate: 16_000 });
    const recorder = createWebPcmRecorder({ echoCancellation: true });
    const preparing = recorder.prepareToRecordAsync();
    await Promise.resolve();
    await fake.emitFrame([0, 0]);
    await preparing;
    expect(fake.getUserMedia).toHaveBeenCalledWith({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  });

  it('produces a 16 kHz WAV blob covering every recorded frame and releases the microphone', async () => {
    const fake = installFakeAudio({ sampleRate: 48_000 });
    const recorder = createWebPcmRecorder({ firstFrameTimeoutMs: 5_000 });
    const preparing = recorder.prepareToRecordAsync();
    await fake.emitFrame(new Array(480).fill(0));
    await preparing;
    recorder.record();
    const voice = (offset: number) => Array.from({ length: 4_800 }, (_, i) => 0.25 * Math.sin((2 * Math.PI * 400 * (i + offset)) / 48_000));
    await fake.emitFrame(voice(0));
    await fake.emitFrame(voice(4_800));

    await recorder.stop();

    expect(recorder.uri).toBe('blob:pcm-recording');
    const blob = fake.createObjectURL.mock.calls[0]![0] as Blob;
    expect(blob.type).toBe('audio/wav');
    // 9,600 samples at 48 kHz = 0.2 s = 3,200 samples at 16 kHz.
    expect(blob.size).toBe(44 + 3_200 * 2);
    expect(fake.track.stop).toHaveBeenCalled();
    expect(fake.contexts[0].close).toHaveBeenCalled();
  });

  it('hands 16 kHz phrases to onPhrase while recording, including the open phrase at stop', async () => {
    const fake = installFakeAudio({ sampleRate: 48_000 });
    const phrases: Float32Array[] = [];
    const recorder = createWebPcmRecorder({ firstFrameTimeoutMs: 5_000, onPhrase: (samples) => phrases.push(samples) });
    const preparing = recorder.prepareToRecordAsync();
    await fake.emitFrame(new Array(480).fill(0));
    await preparing;
    recorder.record();
    const voice = Array.from({ length: 4_800 }, (_, i) => 0.25 * Math.sin((2 * Math.PI * 400 * i) / 48_000));
    await fake.emitFrame(new Array(14_400).fill(0)); // 0.3 s room silence sets the noise floor
    for (let i = 0; i < 10; i += 1) await fake.emitFrame(voice); // 1 s of speech, no pause yet
    expect(phrases).toHaveLength(0);

    await recorder.stop();

    expect(phrases).toHaveLength(1);
    expect(phrases[0]!.length).toBe(20_800); // 1.3 s at 16 kHz
  });

  it('normalizes quiet raw capture so STT gets a consistent level', async () => {
    const fake = installFakeAudio({ sampleRate: 16_000 });
    const recorder = createWebPcmRecorder({ firstFrameTimeoutMs: 5_000 });
    const preparing = recorder.prepareToRecordAsync();
    await fake.emitFrame([0]);
    await preparing;
    recorder.record();
    await fake.emitFrame(Array.from({ length: 16_000 }, (_, i) => (i % 2 ? 0.05 : -0.05)));

    await recorder.stop();

    const blob = fake.createObjectURL.mock.calls[0]![0] as Blob;
    const view = new DataView(await blob.arrayBuffer());
    let peak = 0;
    for (let offset = 44; offset < view.byteLength; offset += 2) peak = Math.max(peak, Math.abs(view.getInt16(offset, true)));
    expect(peak / 32_767).toBeGreaterThan(0.5);
  });

  it('lifts very quiet but clean capture to a usable level', async () => {
    const fake = installFakeAudio({ sampleRate: 16_000 });
    const recorder = createWebPcmRecorder({ firstFrameTimeoutMs: 5_000 });
    const preparing = recorder.prepareToRecordAsync();
    await fake.emitFrame([0]);
    await preparing;
    recorder.record();
    await fake.emitFrame(Array.from({ length: 16_000 }, (_, i) => (i % 2 ? 0.005 : -0.005)));

    await recorder.stop();

    const blob = fake.createObjectURL.mock.calls[0]![0] as Blob;
    const view = new DataView(await blob.arrayBuffer());
    let peak = 0;
    for (let offset = 44; offset < view.byteLength; offset += 2) peak = Math.max(peak, Math.abs(view.getInt16(offset, true)));
    expect(peak / 32_767).toBeGreaterThan(0.15);
  });

  it('puts handed-over audio in front of the recording and its phrases', async () => {
    const fake = installFakeAudio({ sampleRate: 16_000 });
    const phrases: Float32Array[] = [];
    const recorder = createWebPcmRecorder({ firstFrameTimeoutMs: 5_000, onPhrase: (samples) => phrases.push(samples) });
    const preparing = recorder.prepareToRecordAsync();
    await fake.emitFrame([0]);
    await preparing;
    const speech = (n: number) => Array.from({ length: n }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 300 * i) / 16_000));
    recorder.prependAudio(Float32Array.from(speech(16_000)));
    recorder.record();
    await fake.emitFrame(speech(16_000));
    await fake.emitFrame(Array.from({ length: 8_000 }, () => 0));

    await recorder.stop();

    const blob = fake.createObjectURL.mock.calls[0]![0] as Blob;
    expect((blob.size - 44) / 2).toBeGreaterThanOrEqual(32_000);
    expect(phrases.reduce((n, p) => n + p.length, 0)).toBeGreaterThanOrEqual(30_000);
  });

  it('keeps only the last few seconds while hands-free has not heard speech yet', async () => {
    const fake = installFakeAudio({ sampleRate: 16_000 });
    const recorder = createWebPcmRecorder({
      firstFrameTimeoutMs: 5_000,
      endpointing: {
        policy: { silenceMs: 450, minSpeechMs: 120 },
        onEndpoint: () => {},
        loadVadModel: async () => ({ process: async (chunk: Float32Array) => (chunk.every((v) => v === 0.3) ? 0.95 : 0.05) }),
      },
    });
    const preparing = recorder.prepareToRecordAsync();
    await fake.emitFrame([0]);
    await preparing;
    recorder.record();
    const hum = (n: number) => Array.from({ length: n }, (_, i) => 0.01 * Math.sin(i * 1.3));
    for (let second = 0; second < 20; second += 1) await fake.emitFrame(hum(16_000));
    await new Promise((resolve) => setTimeout(resolve, 50));
    await fake.emitFrame(Array.from({ length: 16_000 }, () => 0.3));

    await recorder.stop();

    const blob = fake.createObjectURL.mock.calls[0]![0] as Blob;
    expect((blob.size - 44) / 2 / 16_000).toBeLessThan(6);
  });

  it('keeps quiet raw-mic speech instead of compacting it away as silence', async () => {
    const fake = installFakeAudio({ sampleRate: 16_000 });
    const recorder = createWebPcmRecorder({ firstFrameTimeoutMs: 5_000 });
    const preparing = recorder.prepareToRecordAsync();
    await fake.emitFrame([0]);
    await preparing;
    recorder.record();
    const alternating = (amplitude: number) => Array.from({ length: 16_000 }, (_, i) => (i % 2 ? amplitude : -amplitude));
    await fake.emitFrame(alternating(0.0003));
    await fake.emitFrame(alternating(0.003));
    await fake.emitFrame(alternating(0.0003));

    await recorder.stop();

    expect(recorder.uri).not.toBeNull();
    const blob = fake.createObjectURL.mock.calls[0]![0] as Blob;
    expect((blob.size - 44) / 2).toBeGreaterThanOrEqual(16_000);
  });

  it('releases the microphone when stopped before recording starts', async () => {
    const fake = installFakeAudio({ sampleRate: 48_000 });
    const recorder = createWebPcmRecorder({ firstFrameTimeoutMs: 5_000 });
    const preparing = recorder.prepareToRecordAsync();
    await fake.emitFrame([0]);
    await preparing;

    await recorder.stop();

    expect(recorder.uri).toBeNull();
    expect(fake.track.stop).toHaveBeenCalled();
    expect(fake.contexts[0].close).toHaveBeenCalled();
  });
  it('reports whether hands-free capture has heard the user start speaking', async () => {
    const fake = installFakeAudio({ sampleRate: 16_000 });
    const model = { process: async (chunk: Float32Array) => (chunk.some((sample) => sample > 0.2) ? 0.95 : 0.05) };
    const recorder = createWebPcmRecorder({
      firstFrameTimeoutMs: 5_000,
      endpointing: { policy: { silenceMs: 800, minSpeechMs: 200 }, onEndpoint: () => {}, loadVadModel: async () => model },
    });
    const preparing = recorder.prepareToRecordAsync();
    await fake.emitFrame([0]);
    await preparing;
    recorder.record();
    await fake.emitFrame(new Array(4_096).fill(0.001));
    await vi.waitFor(() => expect(recorder.heardSpeech()).toBe(false));

    await fake.emitFrame(new Array(4_096).fill(0.5));
    await vi.waitFor(() => expect(recorder.heardSpeech()).toBe(true));
    await recorder.stop();
  });

  it.each([
    { label: 'skips noise phrases before hands-free hears speech', speechProbability: 0.05, expected: 0 },
    { label: 'keeps phrases once hands-free hears speech', speechProbability: 0.95, expected: 1 },
  ])('$label', async ({ speechProbability, expected }) => {
    const fake = installFakeAudio({ sampleRate: 16_000 });
    const phrases: Float32Array[] = [];
    const recorder = createWebPcmRecorder({
      firstFrameTimeoutMs: 5_000,
      onPhrase: (samples) => phrases.push(samples),
      endpointing: {
        policy: { silenceMs: 800, minSpeechMs: 200 },
        onEndpoint: () => {},
        loadVadModel: async () => ({ process: async () => speechProbability }),
      },
    });
    const preparing = recorder.prepareToRecordAsync();
    await fake.emitFrame([0]);
    await preparing;
    recorder.record();
    const loud = Array.from({ length: 4_000 }, (_, i) => 0.25 * Math.sin((2 * Math.PI * 300 * i) / 16_000));
    await fake.emitFrame(new Array(4_800).fill(0));
    for (let i = 0; i < 6; i += 1) await fake.emitFrame(loud); // 1.5 s of sound
    await new Promise((resolve) => setTimeout(resolve, 20));
    await fake.emitFrame(new Array(8_000).fill(0)); // pause long enough to cut a phrase

    await recorder.stop();

    expect(phrases).toHaveLength(expected);
  });

  it('treats push-to-talk and handed-over barge-in audio as speech', async () => {
    installFakeAudio({ sampleRate: 16_000 });
    expect(createWebPcmRecorder().heardSpeech()).toBe(true);
    const handedOver = createWebPcmRecorder({ endpointing: { policy: { silenceMs: 800, minSpeechMs: 200 }, onEndpoint: () => {} } });
    handedOver.prependAudio(new Float32Array([0.2]));
    expect(handedOver.heardSpeech()).toBe(true);
  });

  it('skips the upload when the recording holds no speech', async () => {
    const fake = installFakeAudio({ sampleRate: 48_000 });
    const recorder = createWebPcmRecorder({ firstFrameTimeoutMs: 5_000 });
    const preparing = recorder.prepareToRecordAsync();
    await fake.emitFrame([0]);
    await preparing;
    recorder.record();
    await fake.emitFrame(new Array(48_000).fill(0.0005));

    await recorder.stop();

    expect(recorder.uri).toBeNull();
    expect(fake.createObjectURL).not.toHaveBeenCalled();
    expect(fake.track.stop).toHaveBeenCalled();
  });
});
