'use server';
// BFF action of the scheduled-call list (T-591): cancels one call the caller booked. The id comes
// from the browser, so its shape is checked here; the API decides the permission, the feature flag
// and that the call is the caller's own and still waiting.
import type { MessageKey } from '@lavin/i18n';
import { CANCEL_PROBLEMS } from '../../../features/cti/scheduled-calls-model.ts';
import { callApi, post, UUID } from '../../../lib/api-call.ts';
import { problemKey } from '../../../lib/problems.ts';

export type CancelOutcome = { ok: true } | { ok: false; problem: MessageKey };

export async function cancelScheduledCall(id: string): Promise<CancelOutcome> {
  const callId = String(id ?? '');
  if (!UUID.test(callId)) return { ok: false, problem: 'common.error' };
  const outcome = await callApi(`/cti/calls/scheduled/${callId}/cancel`, post());
  return outcome.ok ? { ok: true } : { ok: false, problem: problemKey(CANCEL_PROBLEMS, outcome) };
}
