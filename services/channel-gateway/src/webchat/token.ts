// Anonymous webchat visitor token (T-208): `<payload>.<signature>`, payload = base64url JSON
// `{ v: visitor id, a: account id, e: expiry seconds }`, signature = HMAC-SHA256 with the account's
// inbound secret. It names a random visitor only (no personal data) and is valid for one account.
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

export const VISITOR_TOKEN_TTL_S = 7 * 24 * 3600;

interface Claims {
  v: string;
  a: string;
  e: number;
}

const sign = (secret: string, payload: string) =>
  createHmac('sha256', secret).update(payload).digest('base64url');

export function issueVisitorToken(secret: string, accountId: string, nowMs = Date.now()) {
  const visitorId = randomUUID();
  const claims: Claims = {
    v: visitorId,
    a: accountId,
    e: Math.floor(nowMs / 1000) + VISITOR_TOKEN_TTL_S,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return { visitorId, token: `${payload}.${sign(secret, payload)}` };
}

/** The visitor id of a valid, unexpired token for `accountId`, else null. */
export function verifyVisitorToken(
  secret: string,
  accountId: string,
  token: string,
  nowMs = Date.now(),
): string | null {
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra !== undefined) return null;
  const expected = Buffer.from(sign(secret, payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Claims;
    if (claims.a !== accountId || typeof claims.v !== 'string') return null;
    return claims.e * 1000 > nowMs ? claims.v : null;
  } catch {
    return null;
  }
}
