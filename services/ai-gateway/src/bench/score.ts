// Scoring for the Persian benchmark (T-024). Deterministic checks only; quality notes come from
// reading samples. Persian/Arabic digits, ی/ک and ZWNJ are normalized before comparing.
import { normalizePersian } from '@lavin/i18n';

export interface Question {
  id: number;
  kind: 'fact' | 'unknown' | 'reasoning';
  context: string;
  question: string;
  expect: string[];
}

const compact = (text: string) =>
  normalizePersian(text)
    .toLowerCase()
    .replace(/[\s‌]+/g, '')
    .replace(/٬|,/g, '');

const REFUSALS = [
  'درمتننیامده',
  'ذکرنشده',
  'اشارهنشده',
  'مشخصنشده',
  'اطلاعاتیدرمتن',
  'دردسترسنیست',
  'وجودندارد',
];

export function correct(question: Question, answer: string): boolean {
  const text = compact(answer);
  if (question.kind === 'unknown') return REFUSALS.some((phrase) => text.includes(phrase));
  return question.expect.some((keyword) => text.includes(compact(keyword)));
}

/** Share of letters in the answer that are Persian/Arabic script (Latin names and codes lower it). */
export function persianRatio(answer: string): number {
  const letters = answer.match(/\p{L}/gu) ?? [];
  if (!letters.length) return 0;
  return letters.filter((letter) => /[؀-ۿ]/u.test(letter)).length / letters.length;
}

export function percentile(values: number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
    na += (a[i] ?? 0) ** 2;
    nb += (b[i] ?? 0) ** 2;
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

/** recall@k: the question's own context is among the k most similar distinct contexts. */
export function recallAt(
  k: number,
  questions: number[][],
  contexts: number[][],
  truth: number[],
): number {
  let hits = 0;
  questions.forEach((vector, index) => {
    const ranked = contexts
      .map((context, position) => ({ position, score: cosine(vector, context) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, k)
      .map((item) => item.position);
    if (ranked.includes(truth[index] ?? -1)) hits++;
  });
  return hits / questions.length;
}
