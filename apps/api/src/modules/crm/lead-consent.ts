// Marketing consent given with a lead (T-509 public form, T-567 every intake): one `cust.consent`
// row per address of the lead, on the channel that reaches it (email → `email`, phone → `sms`), so
// the broadcast audience, segments and nurture, which match consent by channel and address, see it.
// A lead without an address gets one row on `channel` (the intake's source) as the record.
import { normalizeIranPhone } from '@lavin/i18n';
import type { Pool } from 'pg';
import { recordConsent } from '../consent/index.ts';

export interface LeadConsent {
  tenantId: string;
  granted: boolean;
  evidence: Record<string, unknown>;
  email?: string | undefined;
  phone?: string | undefined;
  /** Channel of the single row written when the lead has no address. */
  channel: string;
}

/** Records the rows and returns the first id (the lead's `consent_id`). */
export async function recordLeadConsent(pool: Pool, input: LeadConsent) {
  const addresses = [
    ...(input.email ? [{ channel: 'email', address: input.email.trim().toLowerCase() }] : []),
    ...(input.phone ? [{ channel: 'sms', address: normalizeIranPhone(input.phone) }] : []),
  ];
  const targets = addresses.length > 0 ? addresses : [{ channel: input.channel, address: null }];
  const entry = { tenantId: input.tenantId, purpose: 'marketing' as const, granted: input.granted };
  const ids: string[] = [];
  for (const target of targets)
    ids.push(await recordConsent(pool, { ...entry, evidence: input.evidence, ...target }));
  return ids[0];
}
