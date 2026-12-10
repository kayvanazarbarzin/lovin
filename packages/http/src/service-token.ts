// OIDC client-credentials token of a service account (Keycloak clients `lavin-worker`,
// `lavin-api-service`, `lavin-eval-service`; ADR-003): the receiver sees a service principal. Kept in memory, renewed a
// minute before expiry.
export function serviceToken(options: { tokenUrl: string; clientId: string; secret: string }) {
  let cached: { token: string; until: number } | undefined;
  return async () => {
    if (cached && Date.now() < cached.until - 60_000) return cached.token;
    const response = await fetch(options.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: options.clientId,
        client_secret: options.secret,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await response.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!response.ok || !body.access_token)
      throw new Error(`token request refused (${response.status})`);
    cached = { token: body.access_token, until: Date.now() + (body.expires_in ?? 60) * 1000 };
    return body.access_token;
  };
}
