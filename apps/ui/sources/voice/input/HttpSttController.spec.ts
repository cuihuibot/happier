import { beforeEach, describe, expect, it, vi } from 'vitest';

import { encodeMonoPcm16Wav } from './wavEncoding';

const fetchWithTimeout = vi.fn();
let fetchedBlob: Blob = new Blob([]);

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('expo-audio', () => ({ RecordingPresets: { HIGH_QUALITY: { extension: '.m4a' } } }));
vi.mock('@/sync/sync', () => ({ sync: { decryptSecretValue: () => null } }));
vi.mock('@/utils/system/runtimeFetch', () => ({
  runtimeFetch: async () => ({ blob: async () => fetchedBlob }),
}));
vi.mock('@/voice/runtime/fetchWithTimeout', () => ({
  fetchWithTimeout: (...args: unknown[]) => fetchWithTimeout(...args),
  resolveVoiceNetworkTimeoutMs: (_value: unknown, fallback: number) => fallback,
}));

function settingsWithLanguage(assistantLanguage: string | null) {
  return {
    voice: {
      providerId: 'local_direct',
      assistantLanguage,
      adapters: { local_direct: { stt: { baseUrl: 'https://stt.example/v1', apiKey: null, model: 'whisper-1' } } },
    },
  };
}

async function transcribe(settings: unknown): Promise<FormData> {
  const { transcribeRecordedAudioWithHttpStt } = await import('./HttpSttController');
  await transcribeRecordedAudioWithHttpStt({ uri: 'blob:recording', settings });
  return fetchWithTimeout.mock.calls[0]![1].body as FormData;
}

describe('transcribeRecordedAudioWithHttpStt (web)', () => {
  beforeEach(() => {
    fetchWithTimeout.mockReset();
    fetchWithTimeout.mockResolvedValue({ ok: true, json: async () => ({ text: 'hello' }) });
  });

  it('uploads WAV recordings with a matching filename and MIME type', async () => {
    fetchedBlob = new Blob([new Uint8Array(4)], { type: 'audio/wav' });
    const form = await transcribe(settingsWithLanguage(null));
    const file = form.get('file') as File;
    expect(file.name).toBe('recording.wav');
    expect(file.type).toBe('audio/wav');
  });

  it('keeps the WebM name for MediaRecorder output', async () => {
    fetchedBlob = new Blob([new Uint8Array(4)], { type: 'audio/webm;codecs=opus' });
    const form = await transcribe(settingsWithLanguage(null));
    expect((form.get('file') as File).name).toBe('recording.webm');
  });

  it('sends the ISO-639-1 language derived from the preferred BCP-47 language', async () => {
    fetchedBlob = new Blob([new Uint8Array(4)], { type: 'audio/wav' });
    const form = await transcribe(settingsWithLanguage('vi-VN'));
    expect(form.get('language')).toBe('vi');
  });

  it('omits language when auto-detect is selected', async () => {
    fetchedBlob = new Blob([new Uint8Array(4)], { type: 'audio/wav' });
    const form = await transcribe(settingsWithLanguage(null));
    expect(form.has('language')).toBe(false);
  });
  describe('server-side VAD for long recordings', () => {
    const wavBlob = (secondsLong: number) =>
      new Blob([encodeMonoPcm16Wav(new Float32Array(16_000 * secondsLong), 16_000)], { type: 'audio/wav' });
    const withBaseUrl = (baseUrl: string) => {
      const settings = settingsWithLanguage(null);
      settings.voice.adapters.local_direct.stt.baseUrl = baseUrl;
      return settings;
    };

    it('asks a self-hosted server to filter non-speech in long recordings', async () => {
      fetchedBlob = wavBlob(21);
      const form = await transcribe(settingsWithLanguage(null));
      expect(form.get('vad_filter')).toBe('true');
    });

    it('skips VAD for short recordings', async () => {
      fetchedBlob = wavBlob(5);
      const form = await transcribe(settingsWithLanguage(null));
      expect(form.has('vad_filter')).toBe(false);
    });

    it('never sends vad_filter to hosted OpenAI-style APIs', async () => {
      fetchedBlob = wavBlob(21);
      const form = await transcribe(withBaseUrl('https://api.openai.com/v1'));
      expect(form.has('vad_filter')).toBe(false);
    });
  });
});
