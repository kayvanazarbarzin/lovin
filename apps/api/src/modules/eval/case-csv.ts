// Golden-set CSV (T-402): header `key,category,input,expected,failure_signals,must_include,
// must_not_include,weight,expected_sources` in any order; `category`, `input` and `expected` are
// required. One row is one single-turn case (multi-turn cases come as JSON); list cells separate
// items with `|` (`expected_sources`: knowledge document ids, T-408); the weight accepts Persian
// digits and ٫. Every problem names its row and column; the caller saves nothing when there is one.
import { toLatinDigits } from '@lavin/i18n';
import type { z } from 'zod';
import { CsvSyntaxError, parseCsv, type CsvRecord } from '../../csv.ts';
import { caseInput, finishCases, MAX_CASES, type CaseInput, type GoldenCase } from './cases.ts';

const COLUMNS = [
  'key',
  'category',
  'input',
  'expected',
  'failure_signals',
  'must_include',
  'must_not_include',
  'weight',
  'expected_sources',
] as const;
type Column = (typeof COLUMNS)[number];
const REQUIRED: readonly Column[] = ['category', 'input', 'expected'];
const LISTS = ['failure_signals', 'must_include', 'must_not_include', 'expected_sources'] as const;

export interface RowIssue {
  line: number;
  column: string;
  code: string;
}

function readHeader(record: CsvRecord | undefined, issues: RowIssue[]) {
  const names = (record?.cells ?? []).map((cell) => cell.trim().toLowerCase());
  for (const name of names)
    if (!COLUMNS.includes(name as Column))
      issues.push({ line: 1, column: name, code: 'unknown_column' });
  for (const name of REQUIRED)
    if (!names.includes(name)) issues.push({ line: 1, column: name, code: 'missing_column' });
  return names as Column[];
}

const list = (cell: string | undefined) =>
  (cell ?? '')
    .split('|')
    .map((item) => item.trim())
    .filter(Boolean);

function candidate(names: Column[], record: CsvRecord) {
  const cells: Partial<Record<Column, string>> = {};
  names.forEach((name, index) => (cells[name] = (record.cells[index] ?? '').trim()));
  const weight = toLatinDigits(cells.weight ?? '').replace('٫', '.');
  return {
    ...(cells.key ? { key: cells.key } : {}),
    category: cells.category ?? '',
    turns: [{ role: 'user', content: cells.input ?? '' }],
    expected: cells.expected ?? '',
    ...Object.fromEntries(LISTS.map((name) => [name, list(cells[name])])),
    ...(weight ? { weight: Number(weight) } : {}),
  };
}

/** The column a schema problem belongs to (`turns` is the `input` cell) and a short code. */
function rowIssue(line: number, issue: z.core.$ZodIssue): RowIssue {
  const field = String(issue.path[0] ?? '');
  const column = field === 'turns' ? 'input' : field;
  const code =
    issue.code === 'too_small' ? 'required' : issue.code === 'too_big' ? 'too_long' : 'invalid';
  return { line, column, code };
}

function readRows(names: Column[], rows: CsvRecord[]) {
  const issues: RowIssue[] = [];
  const inputs: CaseInput[] = [];
  for (const record of rows) {
    const parsed = caseInput.safeParse(candidate(names, record));
    if (parsed.success) inputs.push(parsed.data);
    else issues.push(...parsed.error.issues.map((issue) => rowIssue(record.line, issue)));
  }
  return { inputs, issues };
}

export function readCaseCsv(text: string): { cases: GoldenCase[]; issues: RowIssue[] } {
  let records: CsvRecord[];
  try {
    records = parseCsv(text);
  } catch (error) {
    if (!(error instanceof CsvSyntaxError)) throw error;
    return { cases: [], issues: [{ line: error.line, column: '', code: 'invalid_csv' }] };
  }
  const [header, ...rows] = records;
  const headerIssues: RowIssue[] = [];
  const names = readHeader(header, headerIssues);
  if (headerIssues.length) return { cases: [], issues: headerIssues };
  if (rows.length === 0) return { cases: [], issues: [{ line: 2, column: '', code: 'no_rows' }] };
  const extra = rows[MAX_CASES];
  if (extra)
    return { cases: [], issues: [{ line: extra.line, column: '', code: 'too_many_rows' }] };
  const read = readRows(names, rows);
  if (read.issues.length) return { cases: [], issues: read.issues };
  const finished = finishCases(read.inputs);
  const issues = finished.issues.map((issue) => ({
    line: rows[issue.index - 1]?.line ?? 0,
    column: issue.field,
    code: issue.code,
  }));
  return { cases: issues.length ? [] : finished.cases, issues };
}
