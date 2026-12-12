// Word error count for the STT sample set (T-517), with the normalisation of docs/poc/stt-fa.md
// (docs/poc/stt-fa-measure.py): one form of ی/ک/ه/ا/و, no diacritics, Latin digits, punctuation
// and ZWNJ as spaces, lower case.
const DIACRITICS = /[\u064B-\u0652\u0670\u0640]/gu;
const PUNCTUATION = /[،؛؟٫٬۔!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~«»…“”‘’–—]/gu;
const DIGITS: Record<string, string> = Object.fromEntries(
  [...'۰۱۲۳۴۵۶۷۸۹', ...'٠١٢٣٤٥٦٧٨٩'].map((digit, index) => [digit, String(index % 10)]),
);

export function normaliseForWer(text: string): string[] {
  return text
    .replace(/[يى]/gu, 'ی')
    .replace(/ك/gu, 'ک')
    .replace(/ة/gu, 'ه')
    .replace(/[أإ]/gu, 'ا')
    .replace(/ؤ/gu, 'و')
    .replace(DIACRITICS, '')
    .replace(/[۰-۹٠-٩]/gu, (digit) => DIGITS[digit] ?? digit)
    .replace(PUNCTUATION, ' ')
    .replace(/\u200c/gu, ' ')
    .toLowerCase()
    .split(/\s+/u)
    .filter(Boolean);
}

/** Levenshtein distance over words. */
function distance(reference: string[], hypothesis: string[]): number {
  let previous = Array.from({ length: hypothesis.length + 1 }, (_, index) => index);
  reference.forEach((word, i) => {
    const current = [i + 1];
    hypothesis.forEach((guess, j) => {
      const substitute = (previous[j] ?? 0) + (word === guess ? 0 : 1);
      current.push(Math.min((previous[j + 1] ?? 0) + 1, (current[j] ?? 0) + 1, substitute));
    });
    previous = current;
  });
  return previous[hypothesis.length] ?? 0;
}

export function wordErrors(reference: string, hypothesis: string) {
  const words = normaliseForWer(reference);
  return { words: words.length, errors: distance(words, normaliseForWer(hypothesis)) };
}
