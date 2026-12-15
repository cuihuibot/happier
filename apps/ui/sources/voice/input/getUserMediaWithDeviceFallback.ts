// Some Windows setups (seen with a Bluetooth headset as the only microphone) fail to open the
// "default" alias with NotReadableError while the same physical device opens fine by its concrete id.
const DEVICE_FALLBACK_ERROR_NAMES = new Set(['NotReadableError', 'AbortError', 'OverconstrainedError']);
const ALIAS_DEVICE_IDS = new Set(['default', 'communications']);
const DEFAULT_LABEL_PREFIX = /^Default\s*-\s*/i;

type MediaDevicesLike = Pick<MediaDevices, 'getUserMedia' | 'enumerateDevices'>;

/** Concrete audio inputs to retry, the device behind the "Default - <label>" alias first. */
export function orderFallbackAudioInputIds(devices: readonly Pick<MediaDeviceInfo, 'kind' | 'deviceId' | 'label'>[]): string[] {
  const inputs = devices.filter((device) => device.kind === 'audioinput');
  const defaultAlias = inputs.find((device) => device.deviceId === 'default');
  const defaultLabel = defaultAlias?.label.replace(DEFAULT_LABEL_PREFIX, '').trim() ?? '';
  const concrete = inputs.filter((device) => device.deviceId && !ALIAS_DEVICE_IDS.has(device.deviceId));
  const preferred = defaultLabel ? concrete.filter((device) => device.label.trim() === defaultLabel) : [];
  const ordered = [...preferred, ...concrete.filter((device) => !preferred.includes(device))];
  return [...new Set(ordered.map((device) => device.deviceId))];
}

function hasExplicitDevice(audio: boolean | MediaTrackConstraints): boolean {
  return typeof audio === 'object' && audio !== null && audio.deviceId !== undefined;
}

/**
 * getUserMedia for audio that retries concrete input devices when the default alias cannot be opened.
 * The original error is rethrown when no concrete device works either.
 */
export async function getUserMediaWithDeviceFallback(
  audio: true | MediaTrackConstraints,
  mediaDevices: MediaDevicesLike = navigator.mediaDevices,
): Promise<MediaStream> {
  try {
    return await mediaDevices.getUserMedia({ audio });
  } catch (error) {
    const name = (error as { name?: unknown } | null)?.name;
    if (typeof name !== 'string' || !DEVICE_FALLBACK_ERROR_NAMES.has(name) || hasExplicitDevice(audio)) throw error;

    let candidates: string[] = [];
    try {
      candidates = orderFallbackAudioInputIds(await mediaDevices.enumerateDevices());
    } catch {
      throw error;
    }
    const base: MediaTrackConstraints = audio === true ? {} : audio;
    for (const deviceId of candidates) {
      try {
        return await mediaDevices.getUserMedia({ audio: { ...base, deviceId: { exact: deviceId } } });
      } catch {
        // try the next device
      }
    }
    throw error;
  }
}
