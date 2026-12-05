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

  it('keeps browser instructions outside the desktop app', async () => {
    tauriDesktop = false;
    const { showMicrophonePermissionDeniedAlert } = await import('./microphonePermissions');
    showMicrophonePermissionDeniedAlert(false);
    expect(alert.mock.calls[0]![1]).toBe('modals.microphoneAccessRequiredBrowserInstructions');
  });
});
