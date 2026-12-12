// What a nurture branch or exit asks about a contact since a moment (T-514): a click on the tracked
// link of one of the enrolment's messages; a lead form submitted with the contact's phone or
// e-mail; a won deal naming the contact. CRM rows are read, never written (ADR-008 §3).
import type { Pool } from 'pg';
import { contactWonSince } from '../crm/index.ts';
import type { Signal } from './nurture-steps.ts';

export interface SignalQuery {
  tenantId: string;
  contactId: string;
  enrollmentId: string;
  since: Date;
}

async function clicked(pool: Pool, query: SignalQuery) {
  const { rows } = await pool.query(
    `SELECT 1 FROM mktg.nurture_event
      WHERE enrollment_id = $1 AND kind = 'link_clicked' AND occurred_at >= $2 LIMIT 1`,
    [query.enrollmentId, query.since],
  );
  return rows.length > 0;
}

async function submitted(pool: Pool, query: SignalQuery) {
  const { rows } = await pool.query(
    `SELECT 1 FROM sale.crm_record c
       JOIN sale.crm_record l
         ON l.tenant_id = c.tenant_id AND l.entity = 'lead' AND l.fields ->> 'source' = 'form'
        AND coalesce(l.created_at, l.changed_at) >= $3
        AND ((nullif(c.fields ->> 'phone', '') IS NOT NULL AND l.fields ->> 'phone' = c.fields ->> 'phone')
          OR (nullif(c.fields ->> 'email', '') IS NOT NULL
              AND lower(l.fields ->> 'email') = lower(c.fields ->> 'email')))
      WHERE c.tenant_id = $1 AND c.entity = 'contact' AND c.record_id = $2 LIMIT 1`,
    [query.tenantId, query.contactId, query.since],
  );
  return rows.length > 0;
}

export function happened(pool: Pool, signal: Signal, query: SignalQuery) {
  if (signal === 'link_clicked') return clicked(pool, query);
  if (signal === 'form_submitted') return submitted(pool, query);
  return contactWonSince(pool, {
    tenantId: query.tenantId,
    contactRecordId: query.contactId,
    since: query.since,
  });
}
