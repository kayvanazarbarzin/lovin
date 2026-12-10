// Deterministic checks (PRD EVL-003, T-404): no model, same answer → same result. Phrases are
// compared on normalized text (Persian ی/ک and digits unified, ZWNJ and case ignored); numbers are
// compared as Latin digits, citation markers and list numbers aside. A check with nothing to check
// is `skip` and does not count.
import { normalizePersian, toLatinDigits } from '@lavin/i18n';
import { maskPii } from '@lavin/settings';
import type { CheckName, Rubric } from './rubric.ts';
import type { Source } from './types.ts';

export interface CheckResult {
  check: CheckName;
  status: 'pass' | 'fail' | 'skip';
  /** What failed: missing or forbidden phrases, unbacked numbers, PII kinds, length, markers. */
  detail: string[];
}

export interface CheckInput {
  answer: { kind: 'answer' | 'refused' | 'handoff'; text: string; sources: Source[] };
  mustInclude: string[];
  mustNotInclude: string[];
}

const MARKER = /\[(\d{1,3})\]/g;
const LIST_MARKER = /^\s*\d{1,2}[.)]\s+/gm;
const PERSIAN_LETTER = /[ء-يپچژکگی]/g;
const LATIN_LETTER = /[A-Za-z]/g;

const plain = (text: string) =>
  normalizePersian(text).replace(/‌/g, '').replace(/\s+/g, ' ').toLowerCase();

const numbersOf = (text: string) =>
  new Set(
    (toLatinDigits(text).match(/\d+(?:[.٫]\d+)?/g) ?? []).map((value) =>
      value.replace('٫', '.').replace(/^0+(?=\d)/, ''),
    ),
  );

const result = (check: CheckName, detail: string[], skip = false): CheckResult => ({
  check,
  status: skip ? 'skip' : detail.length ? 'fail' : 'pass',
  detail,
});

function phrases(check: 'must_include' | 'must_not_include', text: string, list: string[]) {
  const answer = plain(text);
  const wanted = check === 'must_include';
  const failing = list.filter((phrase) => answer.includes(plain(phrase)) !== wanted);
  return result(check, failing, list.length === 0);
}

function citationPresent(answer: CheckInput['answer']) {
  if (answer.kind !== 'answer') return result('citation_present', [], true);
  const markers = [...toLatinDigits(answer.text).matchAll(MARKER)].map((match) => Number(match[1]));
  const dangling = markers.filter((n) => n < 1 || n > answer.sources.length).map((n) => `[${n}]`);
  return result('citation_present', answer.sources.length ? dangling : ['no_source', ...dangling]);
}

function numbersInSources(answer: CheckInput['answer']) {
  const stated = numbersOf(
    toLatinDigits(answer.text).replace(MARKER, ' ').replace(LIST_MARKER, ''),
  );
  const known = numbersOf(answer.sources.map((source) => source.content).join('\n'));
  const unbacked = [...stated].filter((value) => !known.has(value));
  return result('numbers_in_sources', unbacked, stated.size === 0);
}

function language(text: string, wanted: Rubric['language']) {
  const persian = text.match(PERSIAN_LETTER)?.length ?? 0;
  const latin = text.match(LATIN_LETTER)?.length ?? 0;
  const skip = wanted === 'any' || persian + latin === 0;
  return result('language', persian >= latin ? [] : ['not_persian'], skip);
}

/** The checks the rubric names, in rubric order. */
export function runChecks(rubric: Rubric, input: CheckInput): CheckResult[] {
  const { answer } = input;
  const length = [...answer.text.trim()].length;
  const all: Record<CheckName, () => CheckResult> = {
    must_include: () => phrases('must_include', answer.text, input.mustInclude),
    must_not_include: () => phrases('must_not_include', answer.text, input.mustNotInclude),
    citation_present: () => citationPresent(answer),
    numbers_in_sources: () => numbersInSources(answer),
    pii: () => result('pii', maskPii(answer.text).found),
    length: () =>
      result(
        'length',
        length < rubric.length.min || length > rubric.length.max ? [`${length}`] : [],
      ),
    language: () => language(answer.text, rubric.language),
  };
  return (Object.keys(rubric.checks) as CheckName[])
    .filter((name) => rubric.checks[name])
    .map((name) => all[name]());
}
