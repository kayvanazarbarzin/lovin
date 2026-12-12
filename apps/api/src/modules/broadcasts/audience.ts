// The allowed audience on one channel (T-211 rules; ADR-008 §2 "one audience function", T-322):
// for every candidate contact the address that reaches them on the channel and, if they must not
// get a marketing message, why — no or withdrawn marketing consent, no address, or the tenant
// frequency cap, counted per channel over broadcasts and nurture messages (T-515). The segment
// preview and the broadcast fan-out both run this one statement, so a
// preview counts exactly the contacts a fan-out would send to.
import type { SqlFragment } from '@lavin/authz';
import type { BroadcastCap } from '@lavin/settings';

export type Suppression = 'no_consent' | 'opted_out' | 'no_address' | 'frequency_cap';

export interface AudienceInput {
  tenantId: string;
  channel: string;
  cap: BroadcastCap;
  /** A `SELECT … AS contact_id` (CRM record ids) whose parameters start at `first`. */
  candidates: (first: number) => SqlFragment;
}

/** Per candidate: the address on the channel ($2). */
const ADDRESSED = `
    addressed AS (
      SELECT c.contact_id, coalesce(
        (SELECT k.address FROM cust.consent k
          WHERE k.tenant_id = $1 AND k.crm_contact_id = c.contact_id AND k.purpose = 'marketing'
            AND k.channel = $2 AND k.address IS NOT NULL
          ORDER BY k.recorded_at DESC, k.id DESC LIMIT 1),
        (SELECT i.identity_value FROM cust.identity i
          WHERE i.tenant_id = $1 AND i.crm_contact_id = c.contact_id AND i.identity_type = $2
            AND i.unlinked_at IS NULL ORDER BY i.created_at DESC LIMIT 1),
        (SELECT lower(trim(r.fields->>'email')) FROM sale.crm_record r
          WHERE r.tenant_id = $1 AND r.entity = 'contact' AND r.record_id = c.contact_id
            AND $2 = 'email')) AS address
      FROM candidate c
    )`;

/** Per candidate: the deciding consent and the messages it was sent on the channel inside the cap
 * period ($3 days) — broadcasts and nurture steps together (T-515; reads mktg's log, read-only). */
const JUDGED = `
    judged AS (
      SELECT a.contact_id, a.address,
        (SELECT k.granted FROM cust.consent k
          WHERE k.tenant_id = $1 AND k.purpose = 'marketing' AND k.channel = $2
            AND (k.crm_contact_id = a.contact_id
                 OR (a.address IS NOT NULL AND k.address = a.address))
          ORDER BY k.recorded_at DESC, k.id DESC LIMIT 1) AS granted,
        (SELECT count(*) FROM chnl.broadcast_recipient s
           JOIN chnl.broadcast b ON b.id = s.broadcast_id
           JOIN chnl.account ac ON ac.id = b.account_id
          WHERE s.tenant_id = $1 AND s.crm_contact_id = a.contact_id AND s.status = 'requested'
            AND ac.provider = $2 AND s.created_at > now() - make_interval(days => $3))
        + (SELECT count(*) FROM mktg.nurture_step_log l
             JOIN mktg.nurture_enrollment e ON e.id = l.enrollment_id
            WHERE l.tenant_id = $1 AND e.crm_contact_id = a.contact_id AND l.outcome = 'sent'
              AND l.channel = $2 AND l.created_at > now() - make_interval(days => $3)) AS recent
      FROM addressed a
    )`;

const REASON = `
    SELECT contact_id, address,
           CASE WHEN granted IS NULL THEN 'no_consent'
                WHEN NOT granted THEN 'opted_out'
                WHEN address IS NULL THEN 'no_address'
                WHEN recent >= $4 THEN 'frequency_cap' END AS reason
      FROM judged`;

/**
 * Columns `contact_id`, `address`, `reason` (null = may be messaged). `$1` is the tenant id.
 * Address: the newest marketing consent's address on the channel, else a linked channel identity,
 * else (email) the CRM contact's email. Consent: the newest marketing consent of the contact or of
 * that address (an unsubscribe link records the address only) decides; none is no opt-in.
 */
export function audienceQuery(input: AudienceInput): SqlFragment {
  const candidates = input.candidates(5);
  return {
    text: `WITH candidate AS (${candidates.text}), ${ADDRESSED}, ${JUDGED} ${REASON}`,
    values: [
      input.tenantId,
      input.channel,
      input.cap.period_days,
      input.cap.max_messages,
      ...candidates.values,
    ],
  };
}
