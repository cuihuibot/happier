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
