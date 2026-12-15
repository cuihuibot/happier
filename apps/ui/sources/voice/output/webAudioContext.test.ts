import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({ Platform: { OS: 'web' } });
});

import { getWebPlaybackOutput, setWebPlaybackDucked } from './webAudioContext';

function fakeContext() {
  const setTargetAtTime = vi.fn();
  const gain = { gain: { value: 1, setTargetAtTime, cancelScheduledValues: vi.fn() }, connect: vi.fn() };
  const ctx = { currentTime: 3, destination: { id: 'out' }, createGain: vi.fn(() => gain) };
  return { ctx, gain, setTargetAtTime };
}

describe('web playback ducking', () => {
  it('routes playback through one shared gain node that ducks and restores the volume', () => {
    const { ctx, gain, setTargetAtTime } = fakeContext();

    expect(getWebPlaybackOutput(ctx)).toBe(gain);
    expect(getWebPlaybackOutput(ctx)).toBe(gain);
    expect(gain.connect).toHaveBeenCalledWith(ctx.destination);

    setWebPlaybackDucked(true);
    expect(setTargetAtTime).toHaveBeenLastCalledWith(0.2, 3, expect.any(Number));
    setWebPlaybackDucked(false);
    expect(setTargetAtTime).toHaveBeenLastCalledWith(1, 3, expect.any(Number));
  });

  it('plays straight to the destination when the context has no gain nodes', () => {
    const destination = {};
    expect(getWebPlaybackOutput({ destination })).toBe(destination);
  });
});

describe('shared playback context after sleep or an output change', () => {
  function installFakeAudio() {
    const created: Array<{ close: ReturnType<typeof vi.fn>; options: any }> = [];
    class FakeAudioContext {
      close = vi.fn(async () => {});
      options: any;
      constructor(options?: any) {
        this.options = options;
        created.push(this);
      }
    }
    const deviceListeners: Array<() => void> = [];
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('navigator', {
      mediaDevices: { addEventListener: (event: string, listener: () => void) => { if (event === 'devicechange') deviceListeners.push(listener); } },
    });
    return { created, fireDeviceChange: () => deviceListeners.forEach((listener) => listener()) };
  }

  it('reuses one context while nothing changes', async () => {
    vi.resetModules();
    const audio = installFakeAudio();
    const { getOrCreateWebAudioContext } = await import('./webAudioContext');
    expect(getOrCreateWebAudioContext()).toBe(getOrCreateWebAudioContext());
    expect(audio.created).toHaveLength(1);
    vi.unstubAllGlobals();
  });

  it('replaces the context after the audio output devices change, closing the old one only after a clip could end', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    const audio = installFakeAudio();
    const { getOrCreateWebAudioContext } = await import('./webAudioContext');
    const first = getOrCreateWebAudioContext();
    audio.fireDeviceChange();
    const second = getOrCreateWebAudioContext();
    expect(second).not.toBe(first);
    // WebKit shares one hardware output per sample rate while any context uses it; a new rate forces a fresh one.
    expect(audio.created[1]!.options?.sampleRate).toBeDefined();
    expect(audio.created[1]!.options?.sampleRate).not.toBe(audio.created[0]!.options?.sampleRate);
    audio.fireDeviceChange();
    getOrCreateWebAudioContext();
    expect(audio.created[2]!.options?.sampleRate).not.toBe(audio.created[1]!.options?.sampleRate);
    expect(audio.created[0]!.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(audio.created[0]!.close).toHaveBeenCalled();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('replaces the context after the computer slept', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    const audio = installFakeAudio();
    const { getOrCreateWebAudioContext } = await import('./webAudioContext');
    const first = getOrCreateWebAudioContext();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getOrCreateWebAudioContext()).toBe(first);

    vi.setSystemTime(Date.now() + 10 * 60_000);
    await vi.advanceTimersByTimeAsync(5_000);
    const afterWake = getOrCreateWebAudioContext();
    expect(afterWake).not.toBe(first);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(audio.created[0]!.close).toHaveBeenCalled();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
});
