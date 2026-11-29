import { Platform } from 'react-native';

import { sync } from '@/sync/sync';
import { runtimeFetch } from '@/utils/system/runtimeFetch';
import { fetchWithTimeout, resolveVoiceNetworkTimeoutMs } from '@/voice/runtime/fetchWithTimeout';
import { buildOpenAiTranscriptionRequest } from '@/voice/local/openaiCompat';
import { RecordingPresets } from 'expo-audio';
import { SttRequestError } from '@/voice/input/sttRequestError';

export class MissingSttBaseUrlError extends Error {
  constructor() {
    super('missing_stt_base_url');
    this.name = 'MissingSttBaseUrlError';
  }
}

export async function transcribeRecordedAudioWithHttpStt(params: {
  uri: string;
  settings: any;
}): Promise<string | null> {
  const { uri, settings } = params;
  const voice = settings?.voice ?? null;
  const providerId = voice?.providerId;
  const adapter =
    providerId === 'local_direct'
      ? voice?.adapters?.local_direct
      : voice?.adapters?.local_conversation ?? voice?.adapters?.local_direct;

  const networkTimeoutMs = resolveVoiceNetworkTimeoutMs(adapter?.networkTimeoutMs, 15_000);
  const stt = adapter?.stt ?? null;
  const openaiCompat = (stt?.openaiCompat ?? stt) as any;

  const sttBaseUrl = (openaiCompat?.baseUrl ?? '').trim();
  if (!sttBaseUrl) {
    throw new MissingSttBaseUrlError();
  }

  const sttApiKey = openaiCompat?.apiKey ? (sync.decryptSecretValue(openaiCompat.apiKey) ?? null) : null;
  const sttModel = (openaiCompat?.model ?? 'whisper-1') as string;

  const fileName = (RecordingPresets.HIGH_QUALITY as any)?.extension
    ? `recording${(RecordingPresets.HIGH_QUALITY as any).extension}`
    : 'recording.m4a';
  const language = resolveSttLanguage(voice?.assistantLanguage);

  const transcriptionReq = await (async () => {
    if (Platform.OS === 'web' && uri.startsWith('blob:')) {
      const blob = await (await runtimeFetch(uri)).blob();
      return buildOpenAiTranscriptionRequest({
        baseUrl: sttBaseUrl,
        apiKey: sttApiKey,
        model: sttModel,
        language,
        vadFilter: acceptsVadFilterParam(sttBaseUrl) && (await readWavDurationSeconds(blob)) >= LONG_RECORDING_VAD_SECONDS,
        file: { kind: 'web', blob, name: resolveWebRecordingFileName(blob.type) },
      });
    }
    return buildOpenAiTranscriptionRequest({
      baseUrl: sttBaseUrl,
      apiKey: sttApiKey,
      model: sttModel,
      language,
      file: { kind: 'native', uri, name: fileName, mimeType: guessMimeType(fileName) },
    });
  })();

  const response = await fetchWithTimeout(transcriptionReq.url, transcriptionReq.init, networkTimeoutMs, 'stt_timeout');
  if (!response.ok) {
    throw new SttRequestError({ provider: 'openai_compat', status: response.status });
  }

  const json = await response.json().catch(() => null);
  const text = json && typeof json.text === 'string' ? json.text.trim() : '';
  return text || null;
}

/**
 * Long recordings are more likely to contain pauses the client keeps, so ask the server to drop
 * non-speech too. Short clips skip it: server-side VAD adds roughly half a second per request.
 */
const LONG_RECORDING_VAD_SECONDS = 20;

/** Hosted OpenAI-style APIs may reject unknown fields; only self-hosted faster-whisper servers get `vad_filter`. */
function acceptsVadFilterParam(baseUrl: string): boolean {
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  return !/(^|\.)(openai\.com|openai\.azure\.com|groq\.com)$/.test(host);
}

async function readWavDurationSeconds(blob: Blob): Promise<number> {
  if (!/^audio\/(x-)?wav/i.test(blob.type) || blob.size <= 44) return 0;
  const header = new DataView(await blob.slice(0, 44).arrayBuffer());
  const byteRate = header.getUint32(28, true);
  return byteRate > 0 ? (blob.size - 44) / byteRate : 0;
}

/** OpenAI-compatible STT expects ISO-639-1, while voice settings store BCP-47 tags such as `vi-VN`. */
function resolveSttLanguage(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const primary = value.trim().split(/[-_]/)[0]?.toLowerCase() ?? '';
  return /^[a-z]{2}$/.test(primary) ? primary : null;
}

function resolveWebRecordingFileName(blobType: string): string {
  const type = blobType.toLowerCase();
  if (type.startsWith('audio/wav') || type.startsWith('audio/x-wav') || type.startsWith('audio/wave')) return 'recording.wav';
  if (type.startsWith('audio/mp4') || type.startsWith('audio/aac') || type.startsWith('audio/x-m4a')) return 'recording.m4a';
  if (type.startsWith('audio/ogg')) return 'recording.ogg';
  return 'recording.webm';
}

function guessMimeType(uri: string): string {
  const lower = uri.toLowerCase();
  if (lower.endsWith('.webm')) return 'audio/webm';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  return 'audio/mp4';
}
