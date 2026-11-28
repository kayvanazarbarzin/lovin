// Signed unsubscribe links (SALE-012). The token is `<address b64url>.<HMAC-SHA256(key, alias:address)>`
// with the account's own key, so a link cannot be forged or moved to another account or address. It has
// no expiry on purpose: an unsubscribe link must keep working for as long as the mail exists.
// Unsubscribing records a marketing/email consent with granted = false; marketing sends check the newest
// such consent before every message (send.ts).
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';
import { normalizeAddress, type EmailAccount } from './account.ts';

export const UNSUBSCRIBE_PATH = '/api/v1/channels/email/unsubscribe';

function signature(key: string, alias: string, address: string): Buffer {
  return createHmac('sha256', key).update(`${alias}:${address}`).digest();
}

export function unsubscribeToken(account: EmailAccount, address: string): string {
  const normalized = normalizeAddress(address);
  const encoded = Buffer.from(normalized).toString('base64url');
  return `${encoded}.${signature(account.unsubscribeKey, account.alias, normalized).toString('base64url')}`;
}

export function unsubscribeUrl(publicUrl: string, account: EmailAccount, address: string): string {
  const url = new URL(`${UNSUBSCRIBE_PATH}/${account.alias}`, publicUrl);
  url.searchParams.set('t', unsubscribeToken(account, address));
  return url.toString();
}

/** The address the token was issued for, or null when the token is malformed or forged. */
export function verifyUnsubscribeToken(account: EmailAccount, token: string): string | null {
  const [encoded, mac, extra] = token.split('.');
  if (!encoded || !mac || extra !== undefined) return null;
  const address = Buffer.from(encoded, 'base64url').toString('utf8');
  const expected = signature(account.unsubscribeKey, account.alias, address);
  const given = Buffer.from(mac, 'base64url');
  return given.length === expected.length && timingSafeEqual(given, expected) ? address : null;
}

/** May marketing mail go to this address? Only with a granted, not later withdrawn, consent. */
export async function marketingAllowed(pool: Pool, tenantId: string, address: string) {
  const { rows } = await pool.query<{ granted: boolean }>(
    `SELECT granted FROM cust.consent
      WHERE tenant_id = $1 AND purpose = 'marketing' AND channel = 'email' AND address = $2
      ORDER BY recorded_at DESC, id DESC LIMIT 1`,
    [tenantId, normalizeAddress(address)],
  );
  return rows[0]?.granted === true;
}

/** Records the opt-out once; repeated clicks on the same link change nothing. */
export async function unsubscribe(pool: Pool, account: EmailAccount, address: string) {
  const { rowCount } = await pool.query(
    `INSERT INTO cust.consent (tenant_id, purpose, channel, granted, address, evidence)
     SELECT $1, 'marketing', 'email', false, $2, $3
      WHERE coalesce((SELECT granted FROM cust.consent
                       WHERE tenant_id = $1 AND purpose = 'marketing' AND channel = 'email'
                         AND address = $2
                       ORDER BY recorded_at DESC, id DESC LIMIT 1), true)`,
    [account.tenantId, address, { source: 'unsubscribe_link', account_id: account.id }],
  );
  return { recorded: rowCount === 1 };
}
