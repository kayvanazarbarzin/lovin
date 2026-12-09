// Fact-claim guard for generated content copy (T-318, PRD §7.2, CNT-004/005): AI never stores a
// statistic, quote, customer statement or product claim without a source. Sentence by sentence:
// a fact claim must cite an existing numbered source (`[n]`), and every number it states must
// appear in a source it cites; otherwise the sentence is removed. A sentence with a Brand Core
// forbidden word is removed too. Removals are counted and flagged, never silent.
import { toLatinDigits } from '@lavin/i18n';
import { normalizeForCheck } from './injection.ts';

export type CopyFlag = 'uncited_claim_removed' | 'forbidden_word_removed';

export interface CopyPolicy {
  /** Source texts in citation order: `[1]` is the first. */
  sources: string[];
  forbidden: string[];
}

export interface CheckedCopy {
  text: string;
  flags: CopyFlag[];
  removed: { uncited_claim: number; forbidden_word: number };
  /** Source numbers (1-based) the kept text cites. */
  cited: number[];
}

const MARKER = /\[(\d{1,2})\]/g;
const SENTENCE = /[^.!?؟\n]+(?:[.!?؟]+|\n+|$)|\n+/g;
// Matched on lower-case text without ZWNJ, Persian letters unified.
const QUOTE = /[«"“][^«»"“”]{3,}[»"”]/u;
const CUSTOMER =
  /(مشتری|مشتریان|کاربران|خریداران|customers?)[^.!?؟]{0,40}(میگوی|گفته|گفتند|راضی|رضایت|توصیه|say|said|love)|به گفته|رضایت مشتری/u;
const PRODUCT =
  /(بهترین|برترین|اولین|نخستین|تنها |بینظیر|بیرقیب|شماره یک|تضمین|ضمانت|پیشرو|ارزانترین|سریعترین|\bbest\b|\bfirst\b|\bonly\b|guarantee|#1|number one)/u;

const plain = (text: string) => normalizeForCheck(text).replace(/‌/g, '');
const numbersOf = (text: string) =>
  new Set((toLatinDigits(text).match(/\d+(?:[.٫]\d+)?/g) ?? []).map((n) => n.replace('٫', '.')));

function isClaim(sentence: string) {
  const text = plain(sentence.replace(MARKER, ' '));
  return (
    /\d/.test(toLatinDigits(text)) || QUOTE.test(text) || CUSTOMER.test(text) || PRODUCT.test(text)
  );
}

/** Source numbers the sentence cites that exist. */
export function citedIn(sentence: string, sourceCount: number) {
  return [...toLatinDigits(sentence).matchAll(MARKER)]
    .map((match) => Number(match[1]))
    .filter((n) => n >= 1 && n <= sourceCount);
}

/** A claim is backed when a cited source holds every number it states. */
function backed(sentence: string, cited: number[], sourceNumbers: Set<string>[]) {
  const numbers = numbersOf(toLatinDigits(sentence).replace(MARKER, ' '));
  return cited.some((n) => [...numbers].every((value) => sourceNumbers[n - 1]?.has(value)));
}

/** Sentences of a person's text that state a fact claim without citing a source (brandguard). */
export const uncitedClaims = (text: string) =>
  (text.match(SENTENCE) ?? [])
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence && isClaim(sentence) && citedIn(sentence, 99).length === 0);

export function checkCopy(text: string, policy: CopyPolicy): CheckedCopy {
  const sourceNumbers = policy.sources.map(numbersOf);
  const forbidden = policy.forbidden.map(plain).filter(Boolean);
  const removed = { uncited_claim: 0, forbidden_word: 0 };
  const cited = new Set<number>();
  const kept: string[] = [];
  for (const sentence of text.match(SENTENCE) ?? []) {
    if (forbidden.some((word) => plain(sentence).includes(word))) {
      removed.forbidden_word++;
      continue;
    }
    const markers = citedIn(sentence, sourceNumbers.length);
    if (isClaim(sentence) && !backed(sentence, markers, sourceNumbers)) {
      removed.uncited_claim++;
      continue;
    }
    for (const n of markers) cited.add(n);
    kept.push(sentence);
  }
  const flags: CopyFlag[] = [];
  if (removed.uncited_claim) flags.push('uncited_claim_removed');
  if (removed.forbidden_word) flags.push('forbidden_word_removed');
  const clean = kept
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text: clean, flags, removed, cited: [...cited].sort((a, b) => a - b) };
}
