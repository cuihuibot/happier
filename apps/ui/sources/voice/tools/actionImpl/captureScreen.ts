import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { sendSessionMessageWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionSendMessage';
import { invokeTauri, isTauriDesktop } from '@/utils/platform/tauri';
import { buildAttachmentMessageMeta } from '@/components/sessions/attachments/buildAttachmentMessageMeta';
import {
  formatAttachmentsBlock,
  uploadAttachmentDraftsToSession,
  type UploadedAttachment,
} from '@/components/sessions/attachments/uploadAttachmentDraftsToSession';
import { resolveAttachmentsUploadConfig } from '@/components/sessions/attachments/useAttachmentsUploadConfig';
import { randomUUID } from '@/platform/randomUUID';

type NativeScreenCapture = Readonly<{ path: string; base64Png: string; width: number; height: number; sizeBytes: number }>;

export type CaptureScreenDeps = Readonly<{
  isAvailable: () => boolean;
  capture: () => Promise<NativeScreenCapture>;
  uploadImage: (args: Readonly<{ sessionId: string; bytes: Uint8Array; name: string }>) => Promise<UploadedAttachment>;
  send: (args: Readonly<{
    sessionId: string;
    message: string;
    displayText: string;
    metaOverrides: Record<string, unknown>;
  }>) => Promise<unknown>;
}>;

const PERMISSION_HELP =
  'Happier needs Screen Recording permission: System Settings > Privacy & Security > Screen Recording > enable Happier, then ask again.';

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function readErrorCode(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return 'screen_capture_failed';
}

const defaultDeps: CaptureScreenDeps = {
  isAvailable: () => isTauriDesktop(),
  capture: async () => await invokeTauri<NativeScreenCapture>('desktop_capture_screen'),
  uploadImage: async ({ sessionId, bytes, name }) => {
    const settings = storage.getState().settings as Record<string, unknown>;
    const { uploaded } = await uploadAttachmentDraftsToSession({
      sessionId,
      drafts: [{ id: randomUUID(), source: { kind: 'memory', bytes, name, mimeType: 'image/png' }, status: 'pending' }],
      config: resolveAttachmentsUploadConfig(settings),
      applyDraftPatch: () => {},
    });
    const image = uploaded[0];
    if (!image) throw new Error('screen_upload_failed');
    return image;
  },
  send: async ({ sessionId, message, displayText, metaOverrides }) => {
    try {
      await sync.ensureSessionVisibleForMessageRoute(sessionId);
    } catch {
      // Sending reports its own failure if the session still cannot be resolved.
    }
    return await sendSessionMessageWithServerScope({ sessionId, message, displayText, metaOverrides });
  },
};

/**
 * Screenshot of the desktop the user is looking at. Without a session the voice agent gets a local
 * path to open itself; with one, the image is attached to a message sent to that session.
 */
export async function captureScreenForVoiceTool(
  args: Readonly<{ sessionId?: string; message?: string }>,
  deps: CaptureScreenDeps = defaultDeps,
): Promise<unknown> {
  if (!deps.isAvailable()) {
    return { ok: false, errorCode: 'screen_capture_unavailable', errorMessage: 'Screen capture needs the Happier desktop app.' };
  }

  let shot: NativeScreenCapture;
  try {
    shot = await deps.capture();
  } catch (error) {
    const code = readErrorCode(error);
    return code === 'screen_permission_required'
      ? { ok: false, errorCode: code, errorMessage: PERMISSION_HELP }
      : { ok: false, errorCode: 'screen_capture_failed', errorMessage: code };
  }

  const sessionId = args.sessionId?.trim();
  if (!sessionId) {
    return {
      ok: true,
      path: shot.path,
      width: shot.width,
      height: shot.height,
      note: 'Open this image path with your Read tool to see the screen.',
    };
  }

  let uploaded: UploadedAttachment;
  try {
    uploaded = await deps.uploadImage({
      sessionId,
      bytes: decodeBase64(shot.base64Png),
      name: shot.path.split('/').pop() || 'screenshot.png',
    });
  } catch (error) {
    return { ok: false, errorCode: 'screen_upload_failed', errorMessage: readErrorCode(error) };
  }
  const question = args.message?.trim() || 'Here is a screenshot of my screen.';
  const sent = await deps.send({
    sessionId,
    message: `${question}\n\n${formatAttachmentsBlock([uploaded])}`,
    displayText: question,
    metaOverrides: buildAttachmentMessageMeta([uploaded]),
  });
  if (sent && typeof sent === 'object' && (sent as { ok?: unknown }).ok === false) return sent;
  return { ok: true, sent: true, sessionId, width: shot.width, height: shot.height };
}
