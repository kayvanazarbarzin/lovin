// Sends stuck in `queued` (ADR-005 §Channel 4, AT-13; docs/poc/bale.md "Notes for F3"): the process
// died or timed out after the claim, so nobody knows whether the provider has the message. Such a
// send is never retried automatically (claim.ts only re-sends after `failed`); past the timeout it
// gets a `stuck` receipt and is listed for a person to check and resend by hand.
import type { Pool } from 'pg';

export const STUCK_AFTER_MS = 10 * 60_000;

/** Marks outbound messages whose newest receipt is `queued` and older than `olderThanMs`. */
export async function markStuckSends(pool: Pool, olderThanMs = STUCK_AFTER_MS): Promise<number> {
  const { rowCount } = await pool.query(
    `INSERT INTO chnl.delivery_receipt (message_id, status, error)
     SELECT m.id, 'stuck', 'no provider answer recorded; check before resending'
       FROM chnl.message m
       JOIN LATERAL (SELECT status, at FROM chnl.delivery_receipt r WHERE r.message_id = m.id
                      ORDER BY r.at DESC, r.id DESC LIMIT 1) last ON true
      WHERE m.direction = 'out' AND last.status = 'queued'
        AND last.at < now() - make_interval(secs => $1::double precision / 1000)`,
    [olderThanMs],
  );
  return rowCount ?? 0;
}

export interface StuckSend {
  message_id: string;
  account_id: string;
  conversation_id: string;
  client_msg_id: string | null;
  queued_at: Date;
}

/** The tenant's stuck sends, oldest first, for the manual resend list. */
export async function listStuckSends(pool: Pool, tenantId: string): Promise<StuckSend[]> {
  const { rows } = await pool.query<StuckSend>(
    `SELECT m.id AS message_id, m.account_id, m.conversation_id, m.client_msg_id,
            (SELECT min(at) FROM chnl.delivery_receipt q WHERE q.message_id = m.id
              AND q.status = 'queued') AS queued_at
       FROM chnl.message m
       JOIN LATERAL (SELECT status FROM chnl.delivery_receipt r WHERE r.message_id = m.id
                      ORDER BY r.at DESC, r.id DESC LIMIT 1) last ON true
      WHERE m.tenant_id = $1 AND m.direction = 'out' AND last.status = 'stuck'
      ORDER BY queued_at, m.id`,
    [tenantId],
  );
  return rows;
}
