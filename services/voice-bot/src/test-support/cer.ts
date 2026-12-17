// Character error rate of the TTS round trip (T-558), with the normalisation of the STT sample set
// (services/ai-gateway/src/test-support/wer.ts, docs/poc/stt-fa.md): one form of ی/ک/ه/ا/و, no
// diacritics, Latin digits, punctuation and ZWNJ as spaces, words joined by one space.
const DIACRITICS = /[\u064B-\u0652\u0670\u0640]/gu;
const PUNCTUATION = /[،؛؟٫٬۔!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~«»…“”‘’–—]/gu;

function normaliseForCer(text: string): string {
  return text
    .replace(/[يى]/gu, 'ی')
    .replace(/ك/gu, 'ک')
    .replace(/ة/gu, 'ه')
    .replace(/[أإ]/gu, 'ا')
    .replace(/ؤ/gu, 'و')
    .replace(DIACRITICS, '')
    .replace(/[۰-۹]/gu, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(PUNCTUATION, ' ')
    .replace(/\u200c/gu, ' ')
    .split(/\s+/u)
    .filter(Boolean)
    .join(' ');
}

/** Levenshtein distance over characters, divided by the reference length. */
export function characterErrorRate(reference: string, hypothesis: string): number {
  const expected = [...normaliseForCer(reference)];
  const heard = [...normaliseForCer(hypothesis)];
  let previous = Array.from({ length: heard.length + 1 }, (_, index) => index);
  expected.forEach((char, i) => {
    const current = [i + 1];
    heard.forEach((guess, j) => {
      const substitute = (previous[j] ?? 0) + (char === guess ? 0 : 1);
      current.push(Math.min((previous[j + 1] ?? 0) + 1, (current[j] ?? 0) + 1, substitute));
    });
    previous = current;
  });
  return (previous[heard.length] ?? 0) / Math.max(1, expected.length);
}
