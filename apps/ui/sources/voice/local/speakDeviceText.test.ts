import { beforeEach, describe, expect, it, vi } from 'vitest';

const { speak } = vi.hoisted(() => ({
  speak: vi.fn((_text: string, options?: any) => options?.onDone?.()),
}));
vi.mock('expo-speech', () => ({ speak, stop: vi.fn() }));

describe('speakDeviceText', () => {
  beforeEach(() => speak.mockClear());

  it('asks the device for a voice in the preferred language', async () => {
    const { speakDeviceText } = await import('./speakDeviceText');
    await speakDeviceText('Xin chào', undefined, { language: 'vi-VN' });
    expect(speak.mock.calls[0]![1].language).toBe('vi-VN');
  });

  it('leaves the system default voice when no language is set', async () => {
    const { speakDeviceText } = await import('./speakDeviceText');
    await speakDeviceText('Hello', undefined, { language: null });
    expect('language' in speak.mock.calls[0]![1]).toBe(false);
  });

  it('picks a Vietnamese voice for Vietnamese replies when the language is auto-detected', async () => {
    const { speakDeviceText } = await import('./speakDeviceText');
    await speakDeviceText('Tôi đã sửa lỗi trong tệp cấu hình rồi nhé.', undefined, { language: null });
    expect(speak.mock.calls[0]![1].language).toBe('vi-VN');
  });

  it('keeps the default voice for English replies containing a Vietnamese name', async () => {
    const { speakDeviceText } = await import('./speakDeviceText');
    await speakDeviceText('I sent the updated config file to Nguyễn and restarted the server for you.', undefined, { language: null });
    expect('language' in speak.mock.calls[0]![1]).toBe(false);
  });
});
