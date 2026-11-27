// Corteza API token for the adapter's service account (docs/poc/corteza.md condition 1): an auth
// client with the client_credentials grant impersonates the service user. The client secret is
// read through `secret` (conf.secret_ref) only when a new token is needed; tokens live in memory
// and are renewed a minute before they expire (Corteza issues 2 h tokens).
import { CortezaError } from './corteza.ts';

const RENEW_BEFORE_MS = 60_000;

/** conf.secret_ref name of the auth client's secret (stored by `pnpm crm:setup`). */
export const CORTEZA_CLIENT_SECRET = 'crm.corteza.client_secret';

export interface ClientCredentials {
  baseUrl: string;
  clientId: string;
  secret: () => Promise<string>;
}

export function clientCredentialsToken(options: ClientCredentials): () => Promise<string> {
  let cached: { token: string; until: number } | undefined;
  let pending: Promise<string> | undefined;
  const fetchToken = async () => {
    const basic = Buffer.from(`${options.clientId}:${await options.secret()}`).toString('base64');
    const response = await fetch(options.baseUrl.replace(/\/$/, '') + '/auth/oauth2/token', {
      method: 'POST',
      headers: {
        authorization: `Basic ${basic}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials&scope=profile%20api',
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await response.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!response.ok || !body.access_token)
      throw new CortezaError(response.status, 'Corteza token request refused');
    cached = { token: body.access_token, until: Date.now() + (body.expires_in ?? 0) * 1000 };
    return body.access_token;
  };
  return async () => {
    if (cached && Date.now() < cached.until - RENEW_BEFORE_MS) return cached.token;
    pending ??= fetchToken().finally(() => {
      pending = undefined;
    });
    return pending;
  };
}
