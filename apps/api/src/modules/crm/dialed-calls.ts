// Calls asked for from a record's page (T-605) in that record's timeline, within the reader's
// `cti.call.dial` scope over the requester: status and time, with the outcome for the customer and
// the talk time once the call has ended (T-608). No number: a phone the contact's field policy masks
// stays masked. The caller has already checked the record is visible.
import { scopeFilter, type Access } from '@lavin/authz';
import type { Pool } from 'pg';
import { cursorClause, parameters, type TimelineCursor } from './timeline-cursor.ts';

/** How a dialed call went: the customer's leg, or `agent_missed` = the agent's phone never answered. */
export const CALL_OUTCOMES = ['answered', 'missed', 'busy', 'failed', 'agent_missed'] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];

export interface DialedCallItem {
  type: 'call';
  id: string;
  at: string;
  state: string;
  outcome?: CallOutcome;
  duration_seconds?: number;
}

export interface DialedCallQuery {
  related: { type: 'contact' | 'deal'; id: string };
  cursor?: TimelineCursor;
  limit: number;
}

interface CallRow {
  id: string;
  at: Date;
  state: string;
  outcome: CallOutcome | null;
  duration_seconds: number | null;
}

/**
 * The ended call of dial request `d` (its linkedid is the request id, T-606). Not the call's own
 * disposition: that says answered once the agent picks up. The customer's leg is the first answered
 * one that is not the agent's, else the last that rang (a second trunk is one more leg).
 */
const DIALED_CALL = `
  SELECT CASE WHEN c.answered_at IS NULL THEN 'agent_missed' ELSE customer.disposition END AS outcome,
         CASE WHEN customer.disposition = 'answered' AND NOT c.end_estimated
              THEN round(extract(epoch FROM c.ended_at - customer.answered_at))::int
         END AS duration_seconds
    FROM call.call c
    LEFT JOIN LATERAL (
      SELECT l.disposition, l.answered_at FROM call.leg l
       WHERE l.call_id = c.id AND l.ringing_at IS NOT NULL AND l.extension <> d.extension
       ORDER BY l.answered_at NULLS LAST, l.ringing_at DESC LIMIT 1) customer ON true
   WHERE c.tenant_id = d.tenant_id AND c.connection_id = d.connection_id
     AND c.linkedid = d.id::text AND c.ended_at IS NOT NULL`;

export async function dialedCallItems(
  pool: Pool,
  access: Access,
  query: DialedCallQuery,
): Promise<DialedCallItem[]> {
  const values = parameters(query.related.id, query.cursor);
  const scope = scopeFilter(access, 'cti.call.dial', {
    columns: {
      tenant: 'd.tenant_id',
      businessUnit: 'requester.business_unit_id',
      team: 'requester_team.team_id',
      assignee: 'd.requested_by',
      owner: 'd.requested_by',
    },
    firstParameter: values.length + 2,
  });
  const at = 'COALESCE(d.due_at, d.requested_at)';
  const { rows } = await pool.query<CallRow>(
    `SELECT DISTINCT d.id::text, ${at} AS at, d.status AS state, dialed.outcome,
            dialed.duration_seconds
       FROM call.dial_request d LEFT JOIN LATERAL (${DIALED_CALL}) dialed ON true
       LEFT JOIN orgs.user_profile requester ON requester.id = d.requested_by
       LEFT JOIN orgs.team_member requester_team ON requester_team.user_id = d.requested_by
      WHERE d.related_id = $1 AND d.related_type = $${values.length + 1}
        ${cursorClause('d.id::text', at, query.cursor)} AND ${scope.text}
      ORDER BY ${at} DESC, d.id::text DESC LIMIT ${query.limit + 1}`,
    [...values, query.related.type, ...scope.values],
  );
  return rows.map((row) => ({
    type: 'call',
    id: row.id,
    at: row.at.toISOString(),
    state: row.state,
    ...(row.outcome ? { outcome: row.outcome } : {}),
    ...(row.duration_seconds === null ? {} : { duration_seconds: row.duration_seconds }),
  }));
}
