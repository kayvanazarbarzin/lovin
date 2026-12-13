'use server';
// BFF actions of the EVAL pages (T-410). Shapes are checked here; the API decides permission,
// scope and state, and its row errors come back so the import form can show them per row.
import {
  ADAPTERS,
  type ImportFile,
  type Judge,
  type Run,
  type RunStep,
  type Suite,
  type Verdict,
} from '../../../features/eval/eval-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../lib/api-call.ts';
import { apiFetch, currentSession } from '../../../lib/session.ts';

type ApiError = { path: string; message: string };
export type ImportOutcome =
  { ok: true; value: Suite } | { ok: false; status: number; code: string; errors: ApiError[] };

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;
const SUITE_KEY = /^[a-z][a-z0-9_-]{1,63}$/u;
const JUDGES: readonly Judge[] = ['expectation', 'faithfulness', 'brand_voice', 'safety'];
const STEPS: readonly RunStep[] = ['pause', 'resume', 'cancel', 'retry'];
/** Server actions take at most 1 MB; the API's own limit is higher. */
const MAX_FILE = 1_000_000;

export async function createSuite(input: {
  key: string;
  name: string;
  unitId: string;
}): Promise<Outcome<Suite>> {
  const name = input.name.trim();
  if (!SUITE_KEY.test(input.key) || !name || name.length > 200 || !UUID.test(input.unitId))
    return invalid;
  return callApi('/eval/suites', post({ key: input.key, name, business_unit_id: input.unitId }));
}

function importRequest(file: ImportFile, version: number): RequestInit {
  const ifMatch = { 'if-match': `"${version}"` };
  if (file.kind === 'csv')
    return { method: 'POST', headers: { ...ifMatch, 'content-type': 'text/csv' }, body: file.text };
  return {
    method: 'POST',
    headers: { ...ifMatch, 'content-type': 'application/json' },
    body: JSON.stringify({ source: 'json', cases: file.cases }),
  };
}

/** A CSV file → `POST /eval/suites/{id}/import`; JSON cases → `POST /eval/suites/{id}/versions`. */
export async function importCases(input: {
  suiteId: string;
  version: number;
  file: ImportFile;
}): Promise<ImportOutcome> {
  if (!UUID.test(input.suiteId) || !Number.isInteger(input.version))
    return { ...invalid, errors: [] };
  const request = importRequest(input.file, input.version);
  if (String(request.body).length > MAX_FILE)
    return { ok: false, status: 413, code: 'FILE_TOO_LARGE', errors: [] };
  const session = await currentSession();
  if (!session) return { ok: false, status: 401, code: 'AUTHZ_DENIED', errors: [] };
  const path = input.file.kind === 'csv' ? 'import' : 'versions';
  const response = await apiFetch(session, `/eval/suites/${input.suiteId}/${path}`, request);
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (response.ok) return { ok: true, value: body as unknown as Suite };
  return {
    ok: false,
    status: response.status,
    code: typeof body['code'] === 'string' ? body['code'] : 'ERROR',
    errors: Array.isArray(body['errors']) ? (body['errors'] as ApiError[]) : [],
  };
}

export async function startRun(input: {
  suiteId: string;
  target: Record<string, unknown>;
  tokens?: number;
}): Promise<Outcome<Run>> {
  const adapter = input.target['adapter'];
  const known = ADAPTERS.some((value) => value === adapter);
  if (!UUID.test(input.suiteId) || !known || JSON.stringify(input.target).length > MAX_FILE)
    return invalid;
  const budget = input.tokens ? { tokens: input.tokens } : {};
  return callApi('/eval/runs', post({ suite_id: input.suiteId, target: input.target, budget }));
}

export async function changeRun(id: string, step: RunStep): Promise<Outcome<Run>> {
  if (!UUID.test(id) || !STEPS.includes(step)) return invalid;
  return callApi(`/eval/runs/${id}/${step}`, post());
}

export async function addLabel(input: {
  runId: string;
  itemId: string;
  judge: Judge;
  verdict: Verdict;
  score?: number;
  note: string;
}): Promise<Outcome<unknown>> {
  const { runId, itemId, judge, verdict, score, note } = input;
  const scoreOk = score === undefined || (Number.isInteger(score) && score >= 1 && score <= 5);
  const shapeOk = JUDGES.includes(judge) && (verdict === 'pass' || verdict === 'fail');
  if (!UUID.test(runId) || !UUID.test(itemId) || !shapeOk || !scoreOk || note.length > 2000)
    return invalid;
  return callApi(
    `/eval/runs/${runId}/items/${itemId}/labels`,
    post({ judge, verdict, note, ...(score === undefined ? {} : { score }) }),
  );
}

const notRubric = { ok: false, status: 400, code: 'INVALID_RUBRIC' } as const;

/** A JSON rubric typed in the suite page → its next immutable rubric version. */
export async function saveRubric(input: {
  suiteId: string;
  text: string;
  note: string;
}): Promise<Outcome<{ number: number }>> {
  if (!UUID.test(input.suiteId) || input.text.length > MAX_FILE || input.note.length > 500)
    return invalid;
  let rubric: unknown;
  try {
    rubric = JSON.parse(input.text);
  } catch {
    return notRubric;
  }
  if (!rubric || typeof rubric !== 'object' || Array.isArray(rubric)) return notRubric;
  return callApi(`/eval/suites/${input.suiteId}/rubrics`, post({ rubric, note: input.note }));
}
