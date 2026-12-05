import { describe, expect, it, vi } from 'vitest';

import { captureScreenForVoiceTool, type CaptureScreenDeps } from './captureScreen';

const PNG_BASE64 = 'iVBORw0KGgo=';

function createDeps(overrides: Partial<CaptureScreenDeps> = {}): CaptureScreenDeps {
  return {
    isAvailable: () => true,
    capture: vi.fn(async () => ({ path: '/cache/screen-1.png', base64Png: PNG_BASE64, width: 1600, height: 1000, sizeBytes: 8 })),
    uploadImage: vi.fn(async () => ({ name: 'screen.png', path: '.happier/uploads/screen.png', mimeType: 'image/png', sizeBytes: 8 })),
    send: vi.fn(async () => ({ ok: true })),
    ...overrides,
  };
}

describe('captureScreenForVoiceTool', () => {
  it('returns the local image path for the voice agent to look at', async () => {
    const deps = createDeps();

    const result = await captureScreenForVoiceTool({}, deps);

    expect(result).toMatchObject({ ok: true, path: '/cache/screen-1.png', width: 1600, height: 1000 });
    expect(deps.uploadImage).not.toHaveBeenCalled();
    expect(deps.send).not.toHaveBeenCalled();
  });

  it('attaches the screenshot to a message sent to the target session', async () => {
    const deps = createDeps();

    const result = await captureScreenForVoiceTool({ sessionId: 's2', message: 'What is wrong in this view?' }, deps);

    expect(result).toMatchObject({ ok: true, sent: true, sessionId: 's2' });
    const uploadArgs = vi.mocked(deps.uploadImage).mock.calls[0]![0];
    expect(uploadArgs.sessionId).toBe('s2');
    expect(Array.from(uploadArgs.bytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    const sent = vi.mocked(deps.send).mock.calls[0]![0];
    expect(sent.sessionId).toBe('s2');
    expect(sent.displayText).toBe('What is wrong in this view?');
    expect(sent.message).toContain('What is wrong in this view?');
    expect(sent.message).toContain('.happier/uploads/screen.png');
  });

  it('explains how to grant Screen Recording when macOS has not allowed it', async () => {
    const deps = createDeps({ capture: vi.fn(async () => { throw 'screen_permission_required'; }) });

    const result = await captureScreenForVoiceTool({}, deps);

    expect(result).toMatchObject({ ok: false, errorCode: 'screen_permission_required' });
    expect(String((result as { errorMessage?: string }).errorMessage)).toContain('Screen Recording');
  });

  it('reports capture as unavailable outside the desktop app', async () => {
    const deps = createDeps({ isAvailable: () => false });

    expect(await captureScreenForVoiceTool({}, deps)).toMatchObject({ ok: false, errorCode: 'screen_capture_unavailable' });
    expect(deps.capture).not.toHaveBeenCalled();
  });
});
