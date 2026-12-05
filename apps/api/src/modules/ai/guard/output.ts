// Output check (T-307, AI-006, PRD §7.2 fact rule), sentence by sentence so a streamed answer is
// checked before any of it is sent. A sentence stating a number is a fact claim: it must be backed
// by a source that contains every number it states (in `cited` mode the backing source's `[n]` is
// added when the model left it out); otherwise it is removed. A sentence with a policy-refused
// phrase is removed. PII of the kinds the reader may not see is masked last.
import { toLatinDigits } from '@lavin/i18n';
import { maskPii, type PiiKind } from '@lavin/settings';
import { normalizeForCheck } from './injection.ts';

export interface OutputPolicy {
  /** `cited`: grounded reply over numbered sources; `data`: text about one record. */
  mode: 'cited' | 'data' | 'free';
  /** Source texts in citation order (`[1]` is the first); the record digest in `data` mode. */
  sources: string[];
  refusedPhrases: string[];
  maskedPii: readonly PiiKind[];
}

export type OutputFlag =
  'uncited_claim_removed' | 'citation_added' | 'policy_filtered' | 'pii_masked';

const MARKER = /\[(\d{1,2})\]/g;
const LIST_MARKER = /^\s*(\d{1,2}[.)]|[-*•])\s+/;
const BOUNDARY = /[.!?؟]+\s+|\n+/g;
// A fragment that is only citation markers (and quotes/punctuation), e.g. ` [1]` after a period.
const MARKERS_ONLY = /^[\s«»"'“”.,،؛:!?؟()]*(\[\d{1,2}\][\s«»"'“”.,،؛:!?؟()]*)+$/;

const numbersOf = (text: string) =>
  new Set(
    (toLatinDigits(text).match(/\d+(?:[.٫]\d+)?/g) ?? []).map((value) =>
      value.replace('٫', '.').replace(/^0+(?=\d)/, ''),
    ),
  );

/** Splits off the finished sentences; the unfinished tail stays for the next delta. */
function cut(text: string) {
  const sentences: string[] = [];
  let start = 0;
  for (const match of text.matchAll(BOUNDARY)) {
    const end = match.index + match[0].length;
    sentences.push(text.slice(start, end));
    start = end;
  }
  return { sentences, rest: text.slice(start) };
}

function withTrailing(sentence: string, marker: string) {
  const body = sentence.trimEnd();
  const tail = sentence.slice(body.length);
  const stop = /[.!?؟]+$/.exec(body)?.[0] ?? '';
  return `${body.slice(0, body.length - stop.length).trimEnd()} ${marker}${stop}${tail}`;
}

/** The sentence as a checked fact claim: kept, re-cited to the source backing it, or null. */
function claim(policy: OutputPolicy, sourceNumbers: Set<string>[], sentence: string) {
  const latin = toLatinDigits(sentence);
  const cited = [...latin.matchAll(MARKER)].map((match) => Number(match[1]) - 1);
  const numbers = numbersOf(latin.replace(MARKER, ' ').replace(LIST_MARKER, ''));
  const backs = (index: number) => [...numbers].every((value) => sourceNumbers[index]?.has(value));
  if (numbers.size === 0 || policy.mode === 'free') return sentence;
  if (policy.mode === 'data')
    return policy.sources.some((_, index) => backs(index)) ? sentence : null;
  if (cited.some(backs)) return sentence;
  const backing = policy.sources.findIndex((_, index) => backs(index));
  if (backing < 0) return null;
  return withTrailing(sentence.replace(MARKER, '').replace(/ {2,}/g, ' '), `[${backing + 1}]`);
}

export function createOutputFilter(policy: OutputPolicy) {
  const flags = new Set<OutputFlag>();
  const sourceNumbers = policy.sources.map(numbersOf);
  // Whether the previous sentence was removed or got its citation added: its stray marker goes.
  let previousChanged = false;

  function check(sentence: string) {
    if (MARKERS_ONLY.test(toLatinDigits(sentence))) return previousChanged ? '' : sentence;
    previousChanged = true;
    const text = normalizeForCheck(sentence);
    if (policy.refusedPhrases.some((phrase) => text.includes(normalizeForCheck(phrase)))) {
      flags.add('policy_filtered');
      return '';
    }
    const kept = claim(policy, sourceNumbers, sentence);
    if (kept === null) {
      flags.add('uncited_claim_removed');
      return '';
    }
    previousChanged = kept !== sentence;
    if (previousChanged) flags.add('citation_added');
    const masked = maskPii(kept, policy.maskedPii);
    if (masked.found.length > 0) flags.add('pii_masked');
    return masked.text;
  }

  let buffer = '';
  return {
    flags,
    /** The checked text of the sentences this delta finished. */
    push(delta: string) {
      const { sentences, rest } = cut(buffer + delta);
      buffer = rest;
      return sentences.map(check).join('');
    },
    /** The checked tail once the answer is complete. */
    end() {
      const tail = buffer;
      buffer = '';
      return tail ? check(tail) : '';
    },
  };
}
