'use server';
// BFF action of the scheduled-call form (T-585) on the contact and case pages. The arguments come
// from the browser, so the shapes and the time rules are checked again here; the API decides the
// permission (`cti.call.dial`), the feature flag and the caller's own extension. The Idempotency-Key
// makes a retried click one request: the phone rings once.
import type { MessageKey } from '@lavin/i18n';
import {
  RELATED_TYPES,
  SCHEDULE_PROBLEMS,
  scheduleBody,
  type RelatedType,
} from '../../../features/cti/schedule-call-model.ts';
import { callApi, post, UUID } from '../../../lib/api-call.ts';
import { problemKey } from '../../../lib/problems.ts';

export interface ScheduleInput {
  number: string;
  day: string;
  time: string;
  related: { type: string; id: string };
  key: string;
}

export type ScheduleOutcome =
  { ok: true; to: string; at: string } | { ok: false; problem: MessageKey };

const isRelatedType = (value: string): value is RelatedType =>
  (RELATED_TYPES as readonly string[]).includes(value);

export async function scheduleCall(input: ScheduleInput): Promise<ScheduleOutcome> {
  const type = String(input?.related?.type ?? '');
  const id = String(input?.related?.id ?? '');
  const key = String(input?.key ?? '');
  if (!isRelatedType(type) || !UUID.test(id) || !UUID.test(key)) {
    return { ok: false, problem: 'common.error' };
  }
  const form = { number: String(input.number), day: String(input.day), time: String(input.time) };
  const checked = scheduleBody(form, { type, id });
  if (!checked.ok) return checked;
  const request = post(checked.body);
  request.headers = { ...request.headers, 'idempotency-key': key };
  const outcome = await callApi<{ due_at?: string | null }>('/cti/calls/scheduled', request);
  if (!outcome.ok) return { ok: false, problem: problemKey(SCHEDULE_PROBLEMS, outcome) };
  return { ok: true, to: checked.body.to, at: outcome.value.due_at ?? checked.body.at };
}
