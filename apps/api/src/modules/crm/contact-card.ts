// A contact as other modules show it (CTI screen pop, T-215): read from the CRM projection, so it
// works while Corteza is down, with this principal's field policy for `crm.contact` applied.
import { applyFieldPolicy, type Access } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import type { Pool } from 'pg';

export interface ContactCard extends Record<string, unknown> {
  id: string;
  crm_ref: string;
}

export async function findContactCard(
  pool: Pool,
  access: Access,
  crmRef: string,
): Promise<ContactCard | null> {
  const { rows } = await pool.query<{
    name: string | null;
    phone: string | null;
    email: string | null;
  }>(
    `SELECT fields->>'title' AS name, fields->>'phone' AS phone, fields->>'email' AS email
       FROM sale.crm_record WHERE tenant_id = $1 AND entity = 'contact' AND record_id = $2
        AND NOT deleted`,
    [access.tenantId, crmRef],
  );
  const row = rows[0];
  if (!row) return null;
  const card: Record<string, unknown> = {
    id: recordAggregateId(access.tenantId, 'contact', crmRef),
    crm_ref: crmRef,
  };
  for (const [field, value] of Object.entries(row)) if (value) card[field] = value;
  return applyFieldPolicy(access, 'crm.contact', card) as ContactCard;
}
