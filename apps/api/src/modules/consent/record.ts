// Consent records (cust.consent, PRD consent model): who agreed to what, through which channel, with
// which evidence (form id, message id, call id). Other modules record consent only through here.
import type { Queryable } from '@lavin/events';

export interface ConsentEntry {
  tenantId: string;
  purpose: 'marketing' | 'service' | 'recording' | 'ai_processing';
  channel: string;
  granted: boolean;
  evidence: Record<string, unknown>;
  crmContactId?: string | null;
  /** Normalized address the consent is about (email lower-case, phone E.164). */
  address?: string | null;
}

/** Inserts one consent record and returns its id. */
export async function recordConsent(db: Queryable, entry: ConsentEntry): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO cust.consent (tenant_id, crm_contact_id, purpose, channel, granted, evidence, address)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [
      entry.tenantId,
      entry.crmContactId ?? null,
      entry.purpose,
      entry.channel,
      entry.granted,
      entry.evidence,
      entry.address ?? null,
    ],
  );
  const id = rows[0]?.id;
  if (!id) throw new Error('consent not recorded');
  return id;
}
