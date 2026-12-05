export type PhraseTranscriptCollector = {
  add(samples: Float32Array): void;
  /** Resolves once every phrase added so far is transcribed; failed or blank phrases are left out. */
  results(): Promise<string[]>;
};

/** Transcribes live phrases one at a time so they do not compete with each other on the STT server. */
export function createPhraseTranscriptCollector(
  transcribe: (samples: Float32Array) => Promise<string | null>,
): PhraseTranscriptCollector {
  const texts: string[] = [];
  let chain: Promise<void> = Promise.resolve();
  return {
    add(samples) {
      const index = texts.length;
      texts.push('');
      chain = chain.then(async () => {
        try {
          texts[index] = (await transcribe(samples))?.trim() ?? '';
        } catch {
          // A missing phrase only loses the second opinion; the full transcript still goes through.
        }
      });
    },
    async results() {
      await chain;
      return texts.filter(Boolean);
    },
  };
}
