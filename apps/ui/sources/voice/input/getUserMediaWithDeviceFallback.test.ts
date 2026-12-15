import { describe, expect, it, vi } from 'vitest';

import { getUserMediaWithDeviceFallback, orderFallbackAudioInputIds } from './getUserMediaWithDeviceFallback';

const input = (deviceId: string, label: string) => ({ kind: 'audioinput' as const, deviceId, label });
const domError = (name: string) => Object.assign(new Error(name), { name });

const DEVICES = [
  input('default', 'Default - Headset (Galaxy Buds Live (C21E) Hands-Free)'),
  input('communications', 'Communications - Headset (Galaxy Buds Live (C21E) Hands-Free)'),
  input('line-in', 'Line In (Realtek Audio)'),
  input('buds', 'Headset (Galaxy Buds Live (C21E) Hands-Free)'),
  { kind: 'audiooutput' as const, deviceId: 'speakers', label: 'Speakers' },
];

describe('orderFallbackAudioInputIds', () => {
  it('puts the device behind the default alias first and skips aliases and outputs', () => {
    expect(orderFallbackAudioInputIds(DEVICES)).toEqual(['buds', 'line-in']);
  });

  it('keeps enumeration order when the default alias is missing', () => {
    expect(orderFallbackAudioInputIds([input('a', 'Mic A'), input('b', 'Mic B')])).toEqual(['a', 'b']);
  });
});

describe('getUserMediaWithDeviceFallback', () => {
  const stream = { id: 'stream' } as unknown as MediaStream;

  it('retries concrete devices with the same constraints after the default alias fails', async () => {
    const getUserMedia = vi.fn()
      .mockRejectedValueOnce(domError('NotReadableError'))
      .mockResolvedValueOnce(stream);
    const enumerateDevices = vi.fn(async () => DEVICES as unknown as MediaDeviceInfo[]);

    await expect(getUserMediaWithDeviceFallback({ channelCount: 1, echoCancellation: false }, { getUserMedia, enumerateDevices }))
      .resolves.toBe(stream);
    expect(getUserMedia).toHaveBeenLastCalledWith({ audio: { channelCount: 1, echoCancellation: false, deviceId: { exact: 'buds' } } });
  });

  it('moves on to the next device and rethrows the original error when every device fails', async () => {
    const original = domError('NotReadableError');
    const getUserMedia = vi.fn().mockRejectedValueOnce(original).mockRejectedValue(domError('NotReadableError'));
    const enumerateDevices = vi.fn(async () => DEVICES as unknown as MediaDeviceInfo[]);

    await expect(getUserMediaWithDeviceFallback(true, { getUserMedia, enumerateDevices })).rejects.toBe(original);
    expect(getUserMedia.mock.calls.map(([c]) => c.audio)).toEqual([true, { deviceId: { exact: 'buds' } }, { deviceId: { exact: 'line-in' } }]);
  });

  it('does not retry a denied permission or an explicit device request', async () => {
    const enumerateDevices = vi.fn(async () => DEVICES as unknown as MediaDeviceInfo[]);
    const denied = vi.fn().mockRejectedValue(domError('NotAllowedError'));
    await expect(getUserMediaWithDeviceFallback(true, { getUserMedia: denied, enumerateDevices })).rejects.toMatchObject({ name: 'NotAllowedError' });

    const explicit = vi.fn().mockRejectedValue(domError('NotReadableError'));
    await expect(getUserMediaWithDeviceFallback({ deviceId: { exact: 'buds' } }, { getUserMedia: explicit, enumerateDevices }))
      .rejects.toMatchObject({ name: 'NotReadableError' });
    expect(enumerateDevices).not.toHaveBeenCalled();
  });
});
