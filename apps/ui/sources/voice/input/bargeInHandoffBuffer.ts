/**
 * Audio the barge-in monitor hands to the recording that replaces it: a rolling pre-roll while waiting
 * (the words that triggered the barge-in), then everything until the recorder takes over.
 */
export function createBargeInHandoffBuffer(opts: Readonly<{ preRollSamples: number; maxSamples: number }>) {
  let chunks: Float32Array[] = [];
  let total = 0;
  let cap = opts.preRollSamples;

  const trim = () => {
    while (total > cap && chunks.length > 0) {
      const excess = total - cap;
      const head = chunks[0]!;
      if (head.length <= excess) {
        chunks.shift();
        total -= head.length;
      } else {
        chunks[0] = head.subarray(excess);
        total -= excess;
      }
    }
  };

  return {
    push(samples: Float32Array) {
      if (cap === opts.maxSamples && total >= cap) return;
      chunks.push(samples);
      total += samples.length;
      if (cap === opts.maxSamples) {
        // After the barge-in, keep the oldest audio: it holds the start of what the user said.
        if (total > cap) {
          const last = chunks.pop()!;
          const keep = last.length - (total - cap);
          if (keep > 0) chunks.push(last.subarray(0, keep));
          total = cap;
        }
        return;
      }
      trim();
    },
    keepFromHere() {
      cap = opts.maxSamples;
    },
    take(): Float32Array {
      const out = new Float32Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.length;
      }
      chunks = [];
      total = 0;
      return out;
    },
  };
}
