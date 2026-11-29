import * as ExpoSpeech from 'expo-speech';

const VIETNAMESE_LETTER = /[ăâđêôơưĂÂĐÊÔƠƯ\u1EA0-\u1EF9]/;

/** Detects Vietnamese replies so Auto-detect users still get a Vietnamese voice; a few loanwords in English text do not count. */
export function detectDeviceSpeechLanguage(text: string): string | undefined {
    const words = text.match(/\p{L}+/gu) ?? [];
    if (words.length === 0) return undefined;
    const vietnameseWords = words.filter((word) => VIETNAMESE_LETTER.test(word)).length;
    return vietnameseWords / words.length >= 0.2 ? 'vi-VN' : undefined;
}

/** `language` is a BCP-47 tag (e.g. `vi-VN`); when unset the language is detected from the text, else the system default voice is used. */
export async function speakDeviceText(text: string, onStart?: () => void, options?: Readonly<{ language?: string | null }>): Promise<void> {
    const language = typeof options?.language === 'string' && options.language.trim()
        ? options.language.trim()
        : detectDeviceSpeechLanguage(text);

    return await new Promise<void>((resolve, reject) => {
        let settled = false;
        const done = () => {
            if (settled) return;
            settled = true;
            resolve();
        };
        const fail = (err: unknown) => {
            if (settled) return;
            settled = true;
            reject(err);
        };

        try {
            // Notify callers right before we invoke the device speech API.
            // This makes calling code (and tests) more deterministic.
            onStart?.();
            ExpoSpeech.speak(text, {
                ...(language ? { language } : {}),
                onDone: done,
                onStopped: done,
                onError: fail,
            } as any);
        } catch (err) {
            fail(err);
        }
    });
}

export function stopDeviceSpeech(): void {
    try {
        ExpoSpeech.stop();
    } catch {
        // best-effort
    }
}
