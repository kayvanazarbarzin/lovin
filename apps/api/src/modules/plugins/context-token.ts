// The context token of a plugin UI slot (T-547; owner 2026-12-14: Lavin's own ES256 key). Each
// tenant has one signing key, made on first use and kept sealed in `conf.secret_ref`; its public
// half is served as a JWKS (GET /plugins/context-keys) so a plugin checks the token without a
// shared secret. A token says: this user of this tenant opened this slot, on this record, within
// the last five minutes; its audience is the plugin's own client id, so no other plugin accepts it.
// Event deliveries (T-546) are signed with a second key of the tenant, served in the same JWKS, so
// one key never signs two kinds of message.
import { randomUUID } from 'node:crypto';
import { readSecret, storeSecret, type Kek } from '@lavin/settings';
import type { EventSigningKey } from '@lavin/http';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import type { Pool } from 'pg';
import { transaction } from '../../db.ts';

export const CONTEXT_KEY_SECRET = 'plugins.context_signing_key';
export const EVENT_KEY_SECRET = 'plugins.event_signing_key';
const LOCK_NAMES = { [CONTEXT_KEY_SECRET]: 'context', [EVENT_KEY_SECRET]: 'event' } as const;
type KeyName = keyof typeof LOCK_NAMES;
export const CONTEXT_ISSUER = 'urn:lavin:plugin-context';
export const CONTEXT_TOKEN_TYPE = 'lavin-plugin-context+jwt';
const TTL_SECONDS = 300;

interface SigningKey extends EventSigningKey {
  publicJwk: JWK;
}

export interface ContextClaims {
  /** The plugin's Keycloak client id (`plugin.<id>.<tenant>`). */
  audience: string;
  userId: string;
  tenantId: string;
  slot: string;
  record: { type: string; id: string } | null;
}

async function newJwk(): Promise<JWK> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  return { ...(await exportJWK(privateKey)), kid: randomUUID(), alg: 'ES256', use: 'sig' };
}

async function signingKey(jwk: JWK): Promise<SigningKey> {
  const { d: _private, ...publicJwk } = jwk;
  const curve = { name: 'ECDSA', namedCurve: 'P-256' };
  const privateKey = await crypto.subtle.importKey('jwk', jwk, curve, false, ['sign']);
  return { kid: String(jwk.kid), privateKey, publicJwk };
}

/** Under a per-tenant lock, so two processes (API, worker) never make two keys. */
function loadOrCreate(pool: Pool, kek: Kek, tenantId: string, name: KeyName) {
  return transaction(pool, async (tx) => {
    await tx.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('plugins:' || $2 || ':' || $1, 0))",
      [tenantId, LOCK_NAMES[name]],
    );
    const address = { tenantId, name };
    const stored = await readSecret(tx, kek, address);
    const jwk = stored ? (JSON.parse(stored) as JWK) : await newJwk();
    if (!stored) await storeSecret(tx, kek, address, JSON.stringify(jwk));
    return signingKey(jwk);
  });
}

export function contextKeys(pool: Pool, kek: Kek) {
  const keys = new Map<string, Promise<SigningKey>>();
  const forTenant = (tenantId: string, name: KeyName = CONTEXT_KEY_SECRET) => {
    const cacheKey = `${name}:${tenantId}`;
    let key = keys.get(cacheKey);
    if (!key) {
      key = loadOrCreate(pool, kek, tenantId, name);
      keys.set(cacheKey, key);
      key.catch(() => keys.delete(cacheKey));
    }
    return key;
  };
  return {
    async jwks(tenantId: string) {
      const both = await Promise.all([forTenant(tenantId), forTenant(tenantId, EVENT_KEY_SECRET)]);
      return { keys: both.map((key) => key.publicJwk) };
    },
    /** The tenant's key for event deliveries (T-546). */
    eventKey: (tenantId: string): Promise<EventSigningKey> => forTenant(tenantId, EVENT_KEY_SECRET),
    async mint(claims: ContextClaims) {
      const key = await forTenant(claims.tenantId);
      const issuedAt = Math.floor(Date.now() / 1000);
      const token = await new SignJWT({
        tenant_id: claims.tenantId,
        slot: claims.slot,
        ...(claims.record ? { record: claims.record } : {}),
      })
        .setProtectedHeader({ alg: 'ES256', kid: key.kid, typ: CONTEXT_TOKEN_TYPE })
        .setIssuer(CONTEXT_ISSUER)
        .setAudience(claims.audience)
        .setSubject(claims.userId)
        .setIssuedAt(issuedAt)
        .setExpirationTime(issuedAt + TTL_SECONDS)
        .setJti(randomUUID())
        .sign(key.privateKey);
      return { token, expiresAt: new Date((issuedAt + TTL_SECONDS) * 1000) };
    },
  };
}

export type ContextKeys = ReturnType<typeof contextKeys>;
