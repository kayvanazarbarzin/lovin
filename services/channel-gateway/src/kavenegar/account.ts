// Kavenegar accounts (T-531): `credential_ref` holds the JSON below, written only through the channel
// admin API and never returned. The API key becomes a URL path segment, so only letters, digits and
// `-` are accepted; the call host is fixed (`KAVENEGAR_API_BASE`), never admin-entered.
import { readSecret, type Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { CapabilityMatrix, ChannelConnector } from '../connector.ts';
import { kavenegarApi, type KavenegarApi } from './api.ts';
import { kavenegarConnector, type KavenegarCredentials } from './connector.ts';

export const kavenegarCredentialsSchema = z.strictObject({
  api_key: z.string().regex(/^[A-Za-z0-9-]{20,200}$/),
  /** The sending line as the Kavenegar panel shows it, e.g. `2000660110`. */
  line_number: z.string().regex(/^\+?\d{4,20}$/),
});

/** The stored credential JSON, or null when it is not valid. */
export function parseKavenegarCredentials(text: string): KavenegarCredentials | null {
  try {
    const parsed = kavenegarCredentialsSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export interface KavenegarAccount {
  tenantId: string;
  capabilities: CapabilityMatrix;
  connector: ChannelConnector;
  api: KavenegarApi;
  line: string;
}

/** The active account with its connector; null when it is missing, inactive or its secret is gone
 * or invalid (the caller reports that without the secret's content). */
export async function loadKavenegarAccount(
  deps: { pool: Pool; kek: Kek; baseUrl?: string | undefined },
  accountId: string,
): Promise<KavenegarAccount | null> {
  const { rows } = await deps.pool.query<{
    tenant_id: string;
    name: string;
    capabilities: CapabilityMatrix;
  }>(
    `SELECT a.tenant_id, c.name, a.capabilities FROM chnl.account a
       JOIN conf.secret_ref c ON c.id = a.credential_ref AND c.revoked_at IS NULL
      WHERE a.id = $1 AND a.provider = 'kavenegar' AND a.status = 'active'`,
    [accountId],
  );
  const row = rows[0];
  if (!row) return null;
  const secret = await readSecret(deps.pool, deps.kek, { tenantId: row.tenant_id, name: row.name });
  const credentials = secret ? parseKavenegarCredentials(secret) : null;
  if (!credentials) return null;
  const options = { credentials, baseUrl: deps.baseUrl };
  return {
    tenantId: row.tenant_id,
    capabilities: row.capabilities,
    connector: kavenegarConnector(options),
    api: kavenegarApi({ apiKey: credentials.api_key, baseUrl: deps.baseUrl }),
    line: credentials.line_number,
  };
}
