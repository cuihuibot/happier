import { Platform, Linking } from 'react-native';
import { Modal } from '@/modal';
import { AudioModule } from 'expo-audio';
import { t } from '@/text';
import { ensureVoiceForegroundAudioMode } from '@/voice/runtime/voiceAudioMode';
import { invokeTauri, isTauriDesktop } from '@/utils/platform/tauri';
import { getUserMediaWithDeviceFallback } from '@/voice/input/getUserMediaWithDeviceFallback';

const MACOS_MICROPHONE_PRIVACY_SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone';
const WINDOWS_MICROPHONE_PRIVACY_SETTINGS_URL = 'ms-settings:privacy-microphone';
// getUserMedia failures that mean no usable device rather than a denied permission.
const MICROPHONE_DEVICE_ERROR_NAMES = new Set(['NotFoundError', 'NotReadableError', 'OverconstrainedError', 'AbortError']);

function isWindowsDesktop(): boolean {
  return typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent ?? '');
}

export interface MicrophonePermissionResult {
  granted: boolean;
  canAskAgain?: boolean;
  /** getUserMedia error name when the web request failed (e.g. NotAllowedError, NotFoundError). */
  errorName?: string;
}

/**
 * CRITICAL: Request microphone permissions BEFORE starting any audio session
 * Without this, first voice session WILL fail on iOS/Android
 *
 * Uses expo-audio (SDK 52+) - expo-av is deprecated
 */
export async function requestMicrophonePermission(): Promise<MicrophonePermissionResult> {
  try {
    if (Platform.OS === 'web') {
      // Web: Use navigator.mediaDevices API
      try {
        const stream = await getUserMediaWithDeviceFallback(true);
        // Important: Stop the stream immediately after getting permission
        stream.getTracks().forEach(track => track.stop());
        return { granted: true };
      } catch (error: any) {
        // User denied permission or browser doesn't support getUserMedia
        console.error('Web microphone permission denied:', error);
        return { granted: false, canAskAgain: error.name !== 'NotAllowedError', errorName: typeof error?.name === 'string' ? error.name : undefined };
      }
    } else {
      // iOS and Android: Use expo-audio (SDK 52+)
      const result = await AudioModule.requestRecordingPermissionsAsync();

      if (result.granted) {
        await ensureVoiceForegroundAudioMode();

        return { granted: true, canAskAgain: result.canAskAgain };
      }

      return { granted: false, canAskAgain: result.canAskAgain };
    }
  } catch (error) {
    console.error('Error requesting microphone permission:', error);
    return { granted: false };
  }
}

/**
 * Check current microphone permission status without prompting
 */
export async function checkMicrophonePermission(): Promise<MicrophonePermissionResult> {
  try {
    if (Platform.OS === 'web') {
      // Web: Check permission status if available
      if ('permissions' in navigator && 'query' in navigator.permissions) {
        try {
          const result = await navigator.permissions.query({ name: 'microphone' as PermissionName });
          return { granted: result.state === 'granted' };
        } catch {
          // Permission API not supported or microphone permission not queryable
          // We'll have to request to know
          return { granted: false, canAskAgain: true };
        }
      }
      return { granted: false, canAskAgain: true };
    } else {
      // iOS and Android: Use expo-audio (SDK 52+)
      const result = await AudioModule.getRecordingPermissionsAsync();
      return { granted: result.granted, canAskAgain: result.canAskAgain };
    }
  } catch (error) {
    console.error('Error checking microphone permission:', error);
    return { granted: false };
  }
}

/**
 * Show appropriate error message when permission is denied
 */
export function showMicrophonePermissionDeniedAlert(canAskAgain: boolean = false, errorName?: string) {
  if (Platform.OS === 'web' && isTauriDesktop() && errorName && MICROPHONE_DEVICE_ERROR_NAMES.has(errorName)) {
    Modal.alert(t('modals.microphoneUnavailableTitle'), t('modals.microphoneUnavailableDesktop', { reason: errorName }), [{ text: t('common.ok') }]);
    return;
  }
  const title = t('modals.microphoneAccessRequiredTitle');
  const message = canAskAgain
    ? t('modals.microphoneAccessRequiredRequestPermission')
    : t('modals.microphoneAccessRequiredEnableInSettings');

  if (Platform.OS === 'web' && isTauriDesktop()) {
    // The desktop app has no browser site settings; the OS privacy settings own microphone access.
    const windows = isWindowsDesktop();
    Modal.alert(title, t(windows ? 'modals.microphoneAccessRequiredWindowsInstructions' : 'modals.microphoneAccessRequiredDesktopInstructions'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('modals.openSettings'),
        onPress: () => {
          invokeTauri('plugin:opener|open_url', { url: windows ? WINDOWS_MICROPHONE_PRIVACY_SETTINGS_URL : MACOS_MICROPHONE_PRIVACY_SETTINGS_URL }).catch(() => {
            console.error('Could not open microphone privacy settings');
          });
        },
      },
    ]);
  } else if (Platform.OS === 'web') {
    // Web: Show browser-specific instructions
    Modal.alert(
      title,
      t('modals.microphoneAccessRequiredBrowserInstructions'),
      [{ text: t('common.ok') }]
    );
  } else {
    Modal.alert(title, message, [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('modals.openSettings'),
        onPress: () => {
          // Opens app settings on iOS/Android
          Linking.openSettings();
        }
      }
    ]);
  }
}
