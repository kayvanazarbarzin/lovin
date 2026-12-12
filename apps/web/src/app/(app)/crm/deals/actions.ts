'use server';
// BFF actions of the deal pages (T-541). The API decides every move (scope, the pinned pipeline's
// guard, the version) and every edit; these check the shape and forward with the session's token.
// A refused move comes back with the guard's reason so the board can say why.
import {
  FORECAST_CATEGORIES,
  type Deal,
  type DealBoard,
} from '../../../../features/crm/deal-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';
import { apiFetch, currentSession } from '../../../../lib/session.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;
const KEY = /^[a-z0-9_-]{1,40}$/u;
const TEXT = (value: unknown, max: number) => typeof value === 'string' && value.length <= max;
const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const CATEGORIES = new Set<unknown>(FORECAST_CATEGORIES);
/** Absent, cleared (null) or valid. */
const optional = (value: unknown, valid: (value: unknown) => boolean) =>
  value === undefined || value === null || valid(value);

export type MoveResult = { ok: true; deal: Deal } | { ok: false; status: number; detail?: string };

export interface MoveInput {
  dealId: string;
  stageId: string;
  version: number;
  lostReason?: string;
  note?: string;
}

function validMove(input: MoveInput) {
  return (
    UUID.test(input.dealId) &&
    KEY.test(input.stageId) &&
    Number.isSafeInteger(input.version) &&
    (input.lostReason === undefined || TEXT(input.lostReason, 500)) &&
    (input.note === undefined || TEXT(input.note, 2000))
  );
}

export async function moveDeal(input: MoveInput): Promise<MoveResult> {
  if (!validMove(input)) return { ok: false, status: 400 };
  const session = await currentSession();
  if (!session) return { ok: false, status: 401 };
  const response = await apiFetch(session, `/deals/${input.dealId}/transitions`, {
    ...post({
      target_stage_id: input.stageId,
      expected_version: input.version,
      ...(input.lostReason ? { lost_reason: input.lostReason } : {}),
      ...(input.note ? { note: input.note } : {}),
    }),
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (response.ok) return { ok: true, deal: body as unknown as Deal };
  const detail = typeof body['detail'] === 'string' ? body['detail'] : undefined;
  return { ok: false, status: response.status, ...(detail ? { detail } : {}) };
}

/** The server's board, after a move or to undo a refused one. */
export async function reloadBoard(pipelineKey: string): Promise<DealBoard | null> {
  if (!KEY.test(pipelineKey)) return null;
  const outcome = await callApi<DealBoard>(`/deals/boards/${pipelineKey}`);
  return outcome.ok ? outcome.value : null;
}

function validBody(body: Record<string, unknown>, creating: boolean) {
  const known = new Set([
    'title',
    'amount',
    'contact_id',
    'account_id',
    'pipeline_key',
    'expected_close',
    'forecast_category',
  ]);
  const link = (value: unknown) =>
    value === null || (typeof value === 'string' && UUID.test(value));
  return (
    Object.keys(body).every((key) => known.has(key)) &&
    (body['title'] === undefined || TEXT(body['title'], 200)) &&
    (body['amount'] === undefined ||
      body['amount'] === null ||
      typeof body['amount'] === 'number') &&
    (body['contact_id'] === undefined || link(body['contact_id'])) &&
    (body['account_id'] === undefined || link(body['account_id'])) &&
    optional(body['expected_close'], (value) => typeof value === 'string' && DAY.test(value)) &&
    optional(body['forecast_category'], (value) => CATEGORIES.has(value)) &&
    (creating ? KEY.test(String(body['pipeline_key'])) : body['pipeline_key'] === undefined)
  );
}

export async function createDeal(body: Record<string, unknown>): Promise<Outcome<Deal>> {
  if (!validBody(body, true) || !body['title']) return invalid;
  return callApi('/deals', post(body));
}

export async function editDeal(
  target: { id: string; version: number },
  body: Record<string, unknown>,
): Promise<Outcome<Deal>> {
  if (!UUID.test(target.id) || !Number.isSafeInteger(target.version)) return invalid;
  if (!validBody(body, false) || Object.keys(body).length === 0) return invalid;
  return callApi(`/deals/${target.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/merge-patch+json', 'if-match': `"${target.version}"` },
    body: JSON.stringify(body),
  });
}
