import { describe, expect, it } from 'vitest';

import { createBargeInDetector } from './bargeInDetector';

const CHUNK_MS = 32;

function setup() {
  const events: string[] = [];
  const detector = createBargeInDetector({
    onDuck: () => events.push('duck'),
    onUnduck: () => events.push('unduck'),
    onBargeIn: () => events.push('barge-in'),
  });
  const feed = (probability: number, ms: number) => {
    for (let t = 0; t < ms; t += CHUNK_MS) detector.observe(probability);
  };
  return { events, feed };
}

describe('createBargeInDetector', () => {
  it('ignores speech during the warm-up while echo cancellation converges', () => {
    const { events, feed } = setup();
    feed(0.95, 288);
    expect(events).toEqual([]);
  });

  it('ducks on speech onset and barges in once speech is sustained', () => {
    const { events, feed } = setup();
    feed(0.1, 400);
    feed(0.9, 96);
    expect(events).toEqual(['duck']);
    feed(0.9, 320);
    expect(events).toEqual(['duck']);
    feed(0.9, 320);
    expect(events).toEqual(['duck', 'barge-in']);
  });

  it('restores volume after a short sound that is not followed by more speech', () => {
    const { events, feed } = setup();
    feed(0.1, 400);
    feed(0.9, 96);
    feed(0.1, 600);
    expect(events).toEqual(['duck', 'unduck']);
  });

  it('fires barge-in at most once', () => {
    const { events, feed } = setup();
    feed(0.1, 400);
    feed(0.9, 2000);
    expect(events.filter((e) => e === 'barge-in')).toHaveLength(1);
  });

  it('does not count a single noisy chunk as speech onset', () => {
    const { events, feed } = setup();
    feed(0.1, 400);
    for (let i = 0; i < 20; i += 1) {
      feed(0.9, CHUNK_MS);
      feed(0.1, CHUNK_MS * 3);
    }
    expect(events).toEqual([]);
  });

  it('does not add up separate short noises into a barge-in', () => {
    const { events, feed } = setup();
    feed(0.1, 400);
    for (let i = 0; i < 8; i += 1) {
      feed(0.9, 224);
      feed(0.1, 256);
    }
    expect(events).not.toContain('barge-in');
  });

  it('ignores borderline noise that Silero only half believes is speech', () => {
    const { events, feed } = setup();
    feed(0.1, 400);
    feed(0.6, 2000);
    expect(events).toEqual([]);
  });

  it('tolerates the brief dips inside a real sentence', () => {
    const { events, feed } = setup();
    feed(0.1, 400);
    for (let i = 0; i < 6; i += 1) {
      feed(0.9, 160);
      feed(0.2, 64);
    }
    expect(events).toEqual(['duck', 'barge-in']);
  });
});
