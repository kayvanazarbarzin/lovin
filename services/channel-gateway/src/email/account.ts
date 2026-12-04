// Email account settings (ADR-005 §Channel 2). Everything the driver needs lives in secrets referenced
// by `chnl.account`: `credential_ref` holds the JSON below (SMTP + IMAP servers and logins) and
// `webhook_secret_ref` holds the key that signs unsubscribe links. Nothing is read from env or code.
import { readSecret, type Kek } from '@lavin/settings';
import type { CapabilityMatrix } from '../connector.ts';
import type { Pool } from 'pg';
import { z } from 'zod';

const serverSchema = z.object({
  host: z.string().min(1),
  port: z.number().int().min(1).max(65_535),
  /** true = implicit TLS (465/993); false = plain, upgraded by STARTTLS when the server offers it. */
  secure: z.boolean(),
  user: z.string().min(1),
  password: z.string().min(1),
});
export type MailServer = z.infer<typeof serverSchema>;

export const emailSettingsSchema = z.object({
  from: z.email(),
  smtp: serverSchema,
  imap: serverSchema,
});
export type EmailSettings = z.infer<typeof emailSettingsSchema>;

export interface EmailAccount {
  id: string;
  tenantId: string;
  alias: string;
  settings: EmailSettings;
  unsubscribeKey: string;
  capabilities: CapabilityMatrix;
}

interface AccountRow {
  id: string;
  tenant_id: string;
  alias: string;
  credential_name: string;
  unsubscribe_name: string;
  capabilities: CapabilityMatrix;
}

export class EmailAccountError extends Error {}

/** One active email account by id or by its public alias; null when there is none. */
export async function loadEmailAccount(
  pool: Pool,
  kek: Kek,
  key: { id: string } | { alias: string },
): Promise<EmailAccount | null> {
  const { rows } = await pool.query<AccountRow>(
    `SELECT a.id, a.tenant_id, a.alias, c.name AS credential_name, w.name AS unsubscribe_name,
            a.capabilities
       FROM chnl.account a
       JOIN conf.secret_ref c ON c.id = a.credential_ref AND c.revoked_at IS NULL
       JOIN conf.secret_ref w ON w.id = a.webhook_secret_ref AND w.revoked_at IS NULL
      WHERE a.provider = 'email' AND a.status = 'active' AND ${'id' in key ? 'a.id' : 'a.alias'} = $1`,
    ['id' in key ? key.id : key.alias],
  );
  const row = rows[0];
  if (!row) return null;
  const [credential, unsubscribeKey] = await Promise.all([
    readSecret(pool, kek, { tenantId: row.tenant_id, name: row.credential_name }),
    readSecret(pool, kek, { tenantId: row.tenant_id, name: row.unsubscribe_name }),
  ]);
  if (!credential || !unsubscribeKey) throw new EmailAccountError('email account secret missing');
  const settings = emailSettingsSchema.safeParse(parseJson(credential));
  // The zod message can echo values from the secret, so it is not passed on.
  if (!settings.success) throw new EmailAccountError('email account settings invalid');
  return {
    id: row.id,
    tenantId: row.tenant_id,
    alias: row.alias,
    settings: settings.data,
    unsubscribeKey,
    capabilities: row.capabilities,
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Addresses are compared lower-case and trimmed everywhere (consent, conversations). */
export function normalizeAddress(address: string): string {
  return address.trim().toLowerCase();
}
