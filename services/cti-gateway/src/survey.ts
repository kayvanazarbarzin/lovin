// Post-call survey (T-521, PRD CTI-007): the survey IVR's DTMF answer is stored on the call once —
// the first answer wins, so a repeated or replayed event changes nothing — and announced as
// `call.survey.answered.v1` (its own aggregate, so the call's event versions stay as they are). The
// API copies the score to the call's case.
import { randomUUID } from 'node:crypto';
import { createEvent, writeOutbox } from '@lavin/events';
import type { PoolClient } from 'pg';

export async function recordSurvey(
  tx: PoolClient,
  connection: { id: string; tenantId: string },
  event: { linkedid: string; score: number; at: Date },
) {
  const { rows } = await tx.query<{ id: string }>(
    `UPDATE call.call SET csat = $3, csat_at = $4
      WHERE connection_id = $1 AND linkedid = $2 AND csat IS NULL RETURNING id`,
    [connection.id, event.linkedid, event.score, event.at],
  );
  const call = rows[0];
  if (!call) return;
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: connection.tenantId,
      event_type: 'call.survey.answered.v1',
      schema_version: 1,
      aggregate_type: 'call_survey',
      aggregate_id: call.id,
      aggregate_version: 1,
      correlation_id: randomUUID(),
      actor: { type: 'service', id: 'cti-gateway' },
      payload: { connection_id: connection.id, call_id: call.id, score: event.score },
    }),
  );
}
