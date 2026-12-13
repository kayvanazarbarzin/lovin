// Shapes of the EVAL API (T-402…T-410) as the UI reads them, and the small rules the pages share:
// which run steps a status allows, when to keep polling, how an import's row errors are shown,
// and how an uploaded file becomes an import or a fixture target.
export const JUDGES = ['expectation', 'faithfulness', 'brand_voice', 'safety'] as const;
export type Judge = (typeof JUDGES)[number];
export type RunStatus =
  'queued' | 'running' | 'paused' | 'cancelled' | 'budget_exceeded' | 'completed' | 'failed';
export type RunStep = 'pause' | 'resume' | 'cancel' | 'retry';
export const ADAPTERS = ['fixture', 'local_chat', 'channel_stub', 'call_analysis'] as const;
export type Adapter = (typeof ADAPTERS)[number];
export type Scores = Partial<Record<Judge, number>>;
export type Verdict = 'pass' | 'fail';
export type GateReason =
  | 'ITEMS_UNFINISHED'
  | 'ITEMS_FAILED'
  | 'CRITICAL_FAILURE'
  | 'TOO_FEW_CASES'
  | 'BASELINE_REQUIRED'
  | 'JUDGE_NOT_SCORED'
  | 'BASELINE_MISSING_JUDGE'
  | 'JUDGE_BELOW_BASELINE';

export interface Suite {
  id: string;
  key: string;
  name: string;
  business_unit_id: string;
  current_version: number;
  case_count: number | null;
  version: number;
}

export interface SuiteVersion {
  number: number;
  source: 'manual' | 'json' | 'csv' | 'production';
  note: string;
  case_count: number;
  created_at: string;
}

export interface Turn {
  role: 'user' | 'assistant';
  content: string;
}

export interface Case {
  key: string;
  category: string;
  turns: Turn[];
  expected: string;
}

export interface Run {
  id: string;
  suite_id: string;
  suite_version: number;
  rubric_version: number;
  target: { adapter: Adapter; prompt_version_id?: string };
  status: RunStatus;
  stop_reason: string | null;
  tokens_used: number;
  created_at: string;
  progress: {
    total: number;
    queued: number;
    running: number;
    done: number;
    failed: number;
    passed: number;
  };
}

export interface GateJudge {
  judge: Judge;
  mean: number | null;
  count: number;
  baseline: number | null;
  minimum: number | null;
  passed: boolean;
}

export interface Failure {
  item_id: string;
  ordinal: number;
  case_key: string;
  status: string;
  outcome: string | null;
  critical: string[];
  error_code: string | null;
  scores: Scores;
}

export interface RunReport {
  baseline_run_id: string | null;
  gate: {
    passed: boolean;
    reasons: { code: GateReason; judge?: Judge }[];
    cases: { total: number; done: number; failed: number; unfinished: number; critical: number };
    judges: GateJudge[];
  };
  failures: Failure[];
}

export interface QueueItem {
  item_id: string;
  ordinal: number;
  case_key: string;
  status: string;
  turns: Turn[];
  expected: string;
  answer: string | null;
  scores: Scores;
  labels: { judge: Judge; verdict: Verdict; score: number | null }[];
}

export interface LabelQueue {
  judges: Judge[];
  items: QueueItem[];
}

export interface JudgeAgreement {
  judge: Judge;
  pairs: number;
  agreed: number;
  agreement: number | null;
  kappa: number | null;
  disagreements: { item_id: string; ordinal: number; case_key: string }[];
}

export interface Agreement {
  judges: JudgeAgreement[];
  unpaired_labels: number;
}

export interface Diagnostics {
  diagnosed: number;
  not_diagnosed: number;
  counts: Record<string, number>;
  root_causes: Record<string, number>;
}

export interface RowError {
  /** Line of the CSV file (1 = header) or case number of a JSON file. */
  row: number;
  column: string;
  code: string;
}

const STEPS: Record<RunStep, { from: readonly RunStatus[]; permission: string }> = {
  pause: { from: ['queued', 'running'], permission: 'eval.run.cancel' },
  resume: { from: ['paused'], permission: 'eval.run.start' },
  cancel: { from: ['queued', 'running', 'paused'], permission: 'eval.run.cancel' },
  retry: { from: ['completed'], permission: 'eval.run.start' },
};

/** The steps the run's status allows and the caller may be granted (the API decides). */
export function runSteps(status: RunStatus, permissions: Readonly<Record<string, string>>) {
  return (Object.keys(STEPS) as RunStep[]).filter(
    (step) => STEPS[step].from.includes(status) && Boolean(permissions[STEPS[step].permission]),
  );
}

/** A run still being worked: its page re-reads the API until it stops. */
export const isActive = (status: RunStatus) => status === 'queued' || status === 'running';

const ROW_PATH = /^\/(rows|cases)\/(\d+)\/?(.*)$/u;

/** `/rows/<line>/<column>` (CSV) and `/cases/<index>/<field>` (JSON) problem paths as rows. */
export function rowErrors(errors: { path: string; message: string }[]): RowError[] {
  return errors.flatMap((error) => {
    const match = ROW_PATH.exec(error.path);
    if (!match) return [];
    const index = Number(match[2]);
    const row = match[1] === 'cases' ? index + 1 : index;
    const column = match[3] === 'turns' ? 'input' : (match[3] ?? '');
    return [{ row, column, code: error.message }];
  });
}

export type ImportFile = { kind: 'csv'; text: string } | { kind: 'json'; cases: unknown[] };

/** A `.json` file holds an array of cases or `{ "cases": [...] }`; anything else is CSV text. */
export function importFile(name: string, text: string): ImportFile | null {
  if (!name.toLowerCase().endsWith('.json')) return { kind: 'csv', text };
  try {
    const parsed: unknown = JSON.parse(text);
    const cases = Array.isArray(parsed) ? parsed : (parsed as { cases?: unknown })?.cases;
    return Array.isArray(cases) ? { kind: 'json', cases } : null;
  } catch {
    return null;
  }
}

/** Recorded answers of a fixture run: `{ "<case key>": { "text": "..." } }` or `"<case key>": "..."`. */
export function fixtureAnswers(text: string): Record<string, { text: string }> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const answers: Record<string, { text: string }> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const answer = typeof value === 'string' ? value : (value as { text?: unknown })?.text;
      if (typeof answer !== 'string') return null;
      answers[key] = { ...(typeof value === 'object' ? value : {}), text: answer };
    }
    return Object.keys(answers).length ? answers : null;
  } catch {
    return null;
  }
}

/** Unlabelled items first, then by case order. */
export function queueOrder(items: QueueItem[]): QueueItem[] {
  return [...items].sort(
    (a, b) => Number(a.labels.length > 0) - Number(b.labels.length > 0) || a.ordinal - b.ordinal,
  );
}

/** The last user turn: the question the answer replies to. */
export const questionOf = (turns: Turn[]) =>
  [...turns].reverse().find((turn) => turn.role === 'user')?.content ?? '';
