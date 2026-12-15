import { beforeEach, describe, expect, it, vi } from 'vitest';

const alert = vi.fn();
const invokeTauri = vi.fn(async () => {});
let tauriDesktop = true;

vi.mock('react-native', () => ({ Platform: { OS: 'web' }, Linking: { openSettings: vi.fn() } }));
vi.mock('@/modal', () => ({ Modal: { alert: (...args: unknown[]) => alert(...args) } }));
vi.mock('expo-audio', () => ({ AudioModule: {} }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('@/voice/runtime/voiceAudioMode', () => ({ ensureVoiceForegroundAudioMode: async () => {} }));
vi.mock('@/utils/platform/tauri', () => ({
  isTauriDesktop: () => tauriDesktop,
  invokeTauri: (...args: unknown[]) => invokeTauri(...(args as [])),
}));

describe('showMicrophonePermissionDeniedAlert', () => {
  beforeEach(() => {
    alert.mockReset();
    invokeTauri.mockClear();
  });

  it('points the desktop app to macOS microphone privacy settings', async () => {
    tauriDesktop = true;
    const { showMicrophonePermissionDeniedAlert } = await import('./microphonePermissions');
    showMicrophonePermissionDeniedAlert(false);

    const [title, message, buttons] = alert.mock.calls[0]!;
    expect(title).toBe('modals.microphoneAccessRequiredTitle');
    expect(message).toBe('modals.microphoneAccessRequiredDesktopInstructions');
    const open = (buttons as Array<{ text: string; onPress?: () => void }>).find((b) => b.text === 'modals.openSettings');
    open!.onPress!();
    expect(invokeTauri).toHaveBeenCalledWith('plugin:opener|open_url', {
      url: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
    });
  });

  it('points the Windows desktop app to Windows microphone privacy settings', async () => {
    tauriDesktop = true;
    const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/158.0');
    const { showMicrophonePermissionDeniedAlert } = await import('./microphonePermissions');
    showMicrophonePermissionDeniedAlert(false, 'NotAllowedError');

    const [, message, buttons] = alert.mock.calls[0]!;
    expect(message).toBe('modals.microphoneAccessRequiredWindowsInstructions');
    (buttons as Array<{ text: string; onPress?: () => void }>).find((b) => b.text === 'modals.openSettings')!.onPress!();
    expect(invokeTauri).toHaveBeenCalledWith('plugin:opener|open_url', { url: 'ms-settings:privacy-microphone' });
    ua.mockRestore();
  });

  it('reports a missing or busy microphone instead of a permission problem on desktop', async () => {
    tauriDesktop = true;
    const { showMicrophonePermissionDeniedAlert } = await import('./microphonePermissions');
    showMicrophonePermissionDeniedAlert(true, 'NotReadableError');

    const [title, , buttons] = alert.mock.calls[0]!;
    expect(title).toBe('modals.microphoneUnavailableTitle');
    expect((buttons as Array<{ text: string }>).map((b) => b.text)).toEqual(['common.ok']);
    expect(invokeTauri).not.toHaveBeenCalled();
  });

  it('keeps browser instructions outside the desktop app', async () => {
    tauriDesktop = false;
    const { showMicrophonePermissionDeniedAlert } = await import('./microphonePermissions');
    showMicrophonePermissionDeniedAlert(false);
    expect(alert.mock.calls[0]![1]).toBe('modals.microphoneAccessRequiredBrowserInstructions');
  });
});
