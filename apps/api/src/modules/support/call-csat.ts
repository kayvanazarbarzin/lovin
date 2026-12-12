// A phone survey answer on a case (T-521, PRD CTI-007): the post-call survey's score of the call
// that is linked to the case becomes the case's CSAT — once: a case that already has a score keeps
// it, so a redelivered event or a second survey changes nothing. Audited like a reply score.
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';

export async function recordCallCsat(
  tx: ClientBase,
  input: { tenantId: string; caseId: string; callId: string; score: number; correlationId: string },
) {
  const { rows } = await tx.query<{ id: string }>(
    `UPDATE care.ticket SET csat = $3, version = version + 1
      WHERE tenant_id = $1 AND id = $2 AND csat IS NULL RETURNING id`,
    [input.tenantId, input.caseId, input.score],
  );
  if (!rows[0]) return false;
  await writeAudit(tx, {
    tenant_id: input.tenantId,
    actor_type: 'system',
    actor_id: 'cti-survey',
    action: 'support.case.csat',
    entity_type: 'case',
    entity_id: input.caseId,
    changes: { csat: input.score, call_id: input.callId },
    outcome: 'success',
    correlation_id: input.correlationId,
  });
  return true;
}
