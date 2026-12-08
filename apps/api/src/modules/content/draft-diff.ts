// Diff of two draft versions (T-315): blocks are matched by a longest common subsequence; a removed
// block followed by an added one of the same type is reported as "changed" with a word diff.
// One request shares a budget of word-table cells across all blocks; once it is spent, changed
// blocks fall back to before/after, so a diff stays cheap whatever the draft size.
import type { Block } from './draft-body.ts';

export type WordOp = 'same' | 'added' | 'removed';
export interface WordPart {
  op: WordOp;
  text: string;
}
export type BlockDiff =
  | { op: 'same' | 'added' | 'removed'; block: Block }
  | { op: 'changed'; before: Block; after: Block; words: WordPart[] };

type Step =
  { op: 'same'; a: number; b: number } | { op: 'removed'; a: number } | { op: 'added'; b: number };

const MAX_CELLS = 1_000_000;

/** Word-table cells a request may still spend (shared by every changed block of one diff). */
export interface Budget {
  cells: number;
}

/** Edit script turning `a` into `b`, keeping the longest common subsequence. */
export function lcsSteps<T>(a: readonly T[], b: readonly T[], equal: (x: T, y: T) => boolean) {
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1)
    for (let j = b.length - 1; j >= 0; j -= 1)
      table[i * width + j] = equal(a[i] as T, b[j] as T)
        ? (table[(i + 1) * width + j + 1] ?? 0) + 1
        : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
  const cell = (row: number, column: number) => table[row * width + column] ?? 0;
  const steps: Step[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && equal(a[i] as T, b[j] as T))
      steps.push({ op: 'same', a: i++, b: j++ });
    else if (i < a.length && (j === b.length || cell(i + 1, j) >= cell(i, j + 1)))
      steps.push({ op: 'removed', a: i++ });
    else steps.push({ op: 'added', b: j++ });
  }
  return steps;
}

const tokens = (text: string) => text.split(/(\s+)/u).filter((token) => token !== '');

function merge(parts: WordPart[]): WordPart[] {
  const merged: WordPart[] = [];
  for (const part of parts) {
    const last = merged.at(-1);
    if (last?.op === part.op) last.text += part.text;
    else merged.push({ ...part });
  }
  return merged;
}

/** Word-level diff; whitespace is kept so the parts join back into the texts. */
export function diffWords(
  before: string,
  after: string,
  budget: Budget = { cells: MAX_CELLS },
): WordPart[] {
  const a = tokens(before);
  const b = tokens(after);
  const cells = a.length * b.length;
  if (cells > budget.cells)
    return merge([
      { op: 'removed', text: before },
      { op: 'added', text: after },
    ]).filter((part) => part.text !== '');
  budget.cells -= cells;
  const steps = lcsSteps(a, b, (x, y) => x === y);
  return merge(
    steps.map((step) =>
      step.op === 'added'
        ? { op: 'added', text: b[step.b] ?? '' }
        : { op: step.op, text: a[step.a] ?? '' },
    ),
  );
}

const sameBlock = (x: Block, y: Block) =>
  x.type === y.type && x.dir === y.dir && x.asset_id === y.asset_id && x.text === y.text;

/** Pairs a run of removed and added blocks: same type → changed, the rest stay removed/added. */
function pairRun(removed: Block[], added: Block[], budget: Budget): BlockDiff[] {
  const out: BlockDiff[] = [];
  const rest: BlockDiff[] = [];
  const pairs = Math.min(removed.length, added.length);
  for (let index = 0; index < pairs; index += 1) {
    const before = removed[index] as Block;
    const after = added[index] as Block;
    if (before.type === after.type)
      out.push({ op: 'changed', before, after, words: diffWords(before.text, after.text, budget) });
    else rest.push({ op: 'removed', block: before }, { op: 'added', block: after });
  }
  for (const block of removed.slice(pairs)) rest.push({ op: 'removed', block });
  for (const block of added.slice(pairs)) rest.push({ op: 'added', block });
  return [...out, ...rest];
}

export function diffBlocks(before: readonly Block[], after: readonly Block[]): BlockDiff[] {
  const budget: Budget = { cells: MAX_CELLS };
  const result: BlockDiff[] = [];
  let removed: Block[] = [];
  let added: Block[] = [];
  const flush = () => {
    result.push(...pairRun(removed, added, budget));
    removed = [];
    added = [];
  };
  for (const step of lcsSteps(before, after, sameBlock)) {
    if (step.op === 'removed') removed.push(before[step.a] as Block);
    else if (step.op === 'added') added.push(after[step.b] as Block);
    else {
      flush();
      result.push({ op: 'same', block: before[step.a] as Block });
    }
  }
  flush();
  return result;
}
