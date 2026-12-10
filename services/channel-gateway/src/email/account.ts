// Email account settings (ADR-005 §Channel 2). Everything the driver needs lives in secrets referenced
// by `chnl.account`: `credential_ref` holds the JSON below (SMTP plus one inbound server, IMAP or
// POP3, and how to log in) and `webhook_secret_ref` holds the key that signs unsubscribe links.
// Nothing is read from env or code. Login is a password per server, or OAuth2 client credentials for
// Microsoft Exchange Online (T-354): one app registration whose token opens SMTP, IMAP and POP3.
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
  /** Required with password login; unused with OAuth2. */
  password: z.string().min(1).optional(),
});
export type MailServer = z.infer<typeof serverSchema>;

const pop3Schema = serverSchema.extend({
  /** true = mail stays on the server after it is stored (each message is still read once). */
  leave_on_server: z.boolean().default(false),
});

/** Microsoft Entra app (client credentials) allowed to use the mailbox over SMTP/IMAP/POP3. */
export const oauth2Schema = z.object({
  type: z.literal('oauth2'),
  /** Directory (tenant) id or a verified domain; it becomes part of the token URL path. */
  tenant: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,99}$/),
  client_id: z.string().regex(/^[A-Za-z0-9-]{1,100}$/),
  client_secret: z.string().min(1).max(1000),
});
export type OAuth2Settings = z.infer<typeof oauth2Schema>;

const authSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('password') }),
  oauth2Schema,
]);

const SERVERS = ['smtp', 'imap', 'pop3'] as const;

export const emailSettingsSchema = z
  .object({
    from: z.email(),
    auth: authSchema.default({ type: 'password' }),
    smtp: serverSchema,
    imap: serverSchema.optional(),
    pop3: pop3Schema.optional(),
  })
  .superRefine((settings, context) => {
    if (Boolean(settings.imap) === Boolean(settings.pop3))
      context.addIssue({ code: 'custom', path: ['pop3'], message: 'exactly one of imap or pop3' });
    if (settings.auth.type !== 'password') return;
    for (const name of SERVERS)
      if (settings[name] && !settings[name].password)
        context.addIssue({ code: 'custom', path: [name, 'password'], message: 'required' });
  });
export type EmailSettings = z.infer<typeof emailSettingsSchema>;
export type InboundProtocol = 'imap' | 'pop3';

export class EmailAccountError extends Error {}

/** The inbound server the account polls. */
export function inboundOf(settings: EmailSettings): {
  protocol: InboundProtocol;
  server: MailServer;
} {
  if (settings.pop3) return { protocol: 'pop3', server: settings.pop3 };
  if (settings.imap) return { protocol: 'imap', server: settings.imap };
  throw new EmailAccountError('email account has no inbound server');
}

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
