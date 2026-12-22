'use server';
// BFF action of the call-now form (T-600) on the contact and case pages: POST /cti/calls/dial. The
// arguments come from the browser, so the shapes are checked again here; the API decides the
// permission (`cti.call.dial`) and the caller's own extension. The Idempotency-Key makes a retried
// click one request: the phone rings once.
import type { MessageKey } from '@lavin/i18n';
import {
  DIAL_PROBLEMS,
  dialBody,
  RELATED_TYPES,
  type RelatedType,
} from '../../../features/cti/schedule-call-model.ts';
import { callApi, post, UUID } from '../../../lib/api-call.ts';
import { problemKey } from '../../../lib/problems.ts';

export interface DialInput {
  number: string;
  related: { type: string; id: string };
  key: string;
}

export type DialOutcome = { ok: true; to: string } | { ok: false; problem: MessageKey };

const isRelatedType = (value: string): value is RelatedType =>
  (RELATED_TYPES as readonly string[]).includes(value);

export async function dialCall(input: DialInput): Promise<DialOutcome> {
  const type = String(input?.related?.type ?? '');
  const id = String(input?.related?.id ?? '');
  const key = String(input?.key ?? '');
  if (!isRelatedType(type) || !UUID.test(id) || !UUID.test(key)) {
    return { ok: false, problem: 'common.error' };
  }
  const checked = dialBody(String(input.number), { type, id });
  if (!checked.ok) return checked;
  const request = post(checked.body);
  request.headers = { ...request.headers, 'idempotency-key': key };
  const outcome = await callApi<{ id: string }>('/cti/calls/dial', request);
  if (!outcome.ok) return { ok: false, problem: problemKey(DIAL_PROBLEMS, outcome) };
  return { ok: true, to: checked.body.to };
}
