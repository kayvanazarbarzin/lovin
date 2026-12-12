// call.survey.answered.v1 → the case's CSAT (T-521, PRD CTI-007): the gateway stored the post-call
// survey's score on the call; when the call is linked to a case (an agent linked it during the call)
// the case gets the same score, once. A case opened after the call by the follow-up (complaint
// queue) is scored there, right after it is linked (follow-up.ts).
import type { EventHandler } from '@lavin/events';
import type { ClientBase } from 'pg';
import { recordCallCsat } from '../support/index.ts';

export const SURVEY_ANSWERED = 'call.survey.answered.v1';

interface SurveyedCall {
  id: string;
  tenant_id: string;
  csat: number | null;
  related_type: string | null;
  related_id: string | null;
}

/** Copies the call's survey score to its linked case; false when there is nothing to copy. */
export async function scoreLinkedCase(tx: ClientBase, call: SurveyedCall, correlationId: string) {
  if (call.csat === null || call.related_type !== 'case' || !call.related_id) return false;
  return recordCallCsat(tx, {
    tenantId: call.tenant_id,
    caseId: call.related_id,
    callId: call.id,
    score: call.csat,
    correlationId,
  });
}

export function callSurvey(): EventHandler {
  return async (event, tx) => {
    if (event.event_type !== SURVEY_ANSWERED) return;
    const { rows } = await tx.query<SurveyedCall>(
      `SELECT id, tenant_id, csat, related_type, related_id FROM call.call
        WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [String(event.payload['call_id']), event.tenant_id],
    );
    const call = rows[0];
    if (call) await scoreLinkedCase(tx, call, event.correlation_id);
  };
}
