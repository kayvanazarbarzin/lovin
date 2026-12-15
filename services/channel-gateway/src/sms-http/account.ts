// Admin-defined SMS panel accounts (T-531): `credential_ref` holds the whole definition JSON
// (`smsHttpSchema` in @lavin/settings — templates and secrets), written only through the channel
// admin API and never returned.
import { readSecret, smsHttpSchema, type Kek, type SmsHttpDefinition } from '@lavin/settings';
import type { Pool } from 'pg';
import type { CapabilityMatrix, ChannelConnector } from '../connector.ts';
import { smsHttpConnector } from './connector.ts';

/** The stored definition, or null when it is not valid. */
export function parseSmsHttpDefinition(text: string): SmsHttpDefinition | null {
  try {
    const parsed = smsHttpSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export interface SmsHttpDeps {
  pool: Pool;
  kek: Kek;
  /** `host:port` entries allowed on http or private addresses (LAVIN_INTERNAL_HOSTS). */
  internalHosts?: readonly string[] | undefined;
}

export interface SmsHttpAccount {
  tenantId: string;
  capabilities: CapabilityMatrix;
  connector: ChannelConnector;
  definition: SmsHttpDefinition;
}

/** The definition of an account by its row, or null when the secret is gone or invalid. */
export async function definitionOf(
  deps: SmsHttpDeps,
  secret: { tenantId: string; name: string },
): Promise<SmsHttpDefinition | null> {
  const text = await readSecret(deps.pool, deps.kek, secret);
  return text ? parseSmsHttpDefinition(text) : null;
}

/** The active account with its connector; null when it is missing, inactive or its secret is gone
 * or invalid (the caller reports that without the secret's content). */
export async function loadSmsHttpAccount(
  deps: SmsHttpDeps,
  accountId: string,
): Promise<SmsHttpAccount | null> {
  const { rows } = await deps.pool.query<{
    tenant_id: string;
    name: string;
    capabilities: CapabilityMatrix;
  }>(
    `SELECT a.tenant_id, c.name, a.capabilities FROM chnl.account a
       JOIN conf.secret_ref c ON c.id = a.credential_ref AND c.revoked_at IS NULL
      WHERE a.id = $1 AND a.provider = 'sms_http' AND a.status = 'active'`,
    [accountId],
  );
  const row = rows[0];
  if (!row) return null;
  const definition = await definitionOf(deps, { tenantId: row.tenant_id, name: row.name });
  if (!definition) return null;
  return {
    tenantId: row.tenant_id,
    capabilities: row.capabilities,
    connector: smsHttpConnector({ definition, internalHosts: deps.internalHosts }),
    definition,
  };
}
