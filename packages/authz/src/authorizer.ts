// Access with a Valkey cache (ADR-003 §Authorization 7): entries live 30 s and are keyed by a
// per-tenant generation, so `invalidate` (on every `authz.changed` event) retires all of a tenant's
// entries with one INCR. A cache failure never blocks a decision: it falls back to Postgres.
import { createHash } from 'node:crypto';
import type { EventHandler } from '@lavin/events';
import type { Redis } from 'ioredis';
import type { Access, AuthzPrincipal } from './access.ts';
import { loadAccess, type Database } from './load.ts';

/** Published (via the outbox) by every change to roles, bindings or field policies. */
export const AUTHZ_CHANGED_EVENT = 'authz.changed.v1';

export interface AuthorizerOptions {
  db: Database;
  cache: Redis;
  ttlSeconds?: number;
  onCacheError?: (error: unknown) => void;
}

export interface Authorizer {
  access(principal: AuthzPrincipal, beforeLoad?: () => Promise<void>): Promise<Access>;
  invalidate(tenantId: string): Promise<void>;
}

export function createAuthorizer(options: AuthorizerOptions): Authorizer {
  const { cache } = options;
  const ttl = options.ttlSeconds ?? 30;
  const report = (error: unknown) => {
    options.onCacheError?.(error);
    return null;
  };
  return {
    async access(principal, beforeLoad) {
      const key = await cacheKey(cache, principal).catch(report);
      const cached = key ? await cache.get(key).catch(report) : null;
      if (cached) return JSON.parse(cached) as Access;
      await beforeLoad?.();
      const access = await loadAccess(options.db, principal);
      if (key) await cache.set(key, JSON.stringify(access), 'EX', ttl).catch(report);
      return access;
    },
    async invalidate(tenantId) {
      await cache.incr(generationKey(tenantId));
    },
  };
}

/** Consumer handler for `authz.changed.v1`; failures are retried by packages/events. */
export function onAuthzChanged(authorizer: Pick<Authorizer, 'invalidate'>): EventHandler {
  return (event) => authorizer.invalidate(event.tenant_id);
}

async function cacheKey(cache: Redis, principal: AuthzPrincipal): Promise<string> {
  const generation = (await cache.get(generationKey(principal.tenantId))) ?? '0';
  const id = principal.kind === 'service' ? principal.clientId : principal.subject;
  const identity = JSON.stringify([
    principal.kind,
    id,
    principal.issuedAt,
    [...principal.groups].sort(),
  ]);
  const digest = createHash('sha256').update(identity).digest('base64url');
  return `authz:${principal.tenantId}:${generation}:${digest}`;
}

function generationKey(tenantId: string): string {
  return `authz:${tenantId}:generation`;
}
