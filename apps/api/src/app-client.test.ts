// T-560: a route reserved for one service client (route config `client`) is called by that client
// only, and that client calls no other route, whatever its role grants (a leaked voice bot token
// must not list contacts or cases through the general routes); each refusal is audited.
import { randomUUID } from 'node:crypto';
import { buildAccess } from '@lavin/authz';
import type { FastifyInstance } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import type { Principal } from './auth.ts';
import type { AuditEntry } from './modules/audit/index.ts';

const TENANT = randomUUID();
const denied: AuditEntry[] = [];
const principal = (clientId: string, kind: Principal['kind'] = 'service'): Principal => ({
  kind,
  clientId,
  subject: randomUUID(),
  tenantId: TENANT,
  issuedAt: 0,
  roles: [],
  groups: [],
});
/** The bearer token names the caller. */
const CALLERS: Record<string, Principal> = {
  bot: principal('lavin-bot'),
  worker: principal('lavin-worker'),
  person: principal('lavin-bot', 'user'),
};

const routes: FastifyPluginAsyncZod = async (api) => {
  api.get('/leads', { config: { permission: 'crm.lead.view' } }, () => ({ leads: [] }));
  const config = { permission: 'crm.lead.view', client: 'lavin-bot' } as const;
  api.get('/bot/leads', { config }, () => ({ leads: [] }));
};

let app: FastifyInstance;
beforeAll(async () => {
  const row = {
    permission: 'crm.lead.view',
    effect: 'allow',
    permissionScope: 'tenant',
    maxScope: 'global',
    bindingScope: 'tenant',
    bindingScopeId: null,
  } as const;
  app = await buildApp({
    verifyToken: async (token) => {
      const caller = CALLERS[token];
      return caller ? { ok: true, principal: caller } : { ok: false, reason: 'invalid' };
    },
    authorizer: {
      access: async () =>
        buildAccess({ tenantId: TENANT, org: null, rows: [row], fieldPolicies: [] }),
    },
    audit: {
      write: async (entry) => {
        denied.push(entry);
      },
      list: async () => ({ items: [], next_cursor: null }),
    },
    readiness: {},
    issuer: 'http://keycloak.test/realms/lavin',
    modules: [routes],
  });
});

afterAll(async () => {
  await app?.close();
});

const call = async (who: keyof typeof CALLERS, url: string) =>
  (await app.inject({ url: `/api/v1${url}`, headers: { authorization: `Bearer ${who}` } }))
    .statusCode;

it.each([
  ['bot', '/bot/leads', 200],
  ['bot', '/leads', 403],
  ['bot', '/me', 403],
  ['worker', '/bot/leads', 403],
  ['person', '/bot/leads', 403],
  ['worker', '/leads', 200],
] as const)('%s calls %s → %s', async (who, url, status) => {
  const before = denied.length;
  expect(await call(who, url)).toBe(status);
  expect(denied.length - before).toBe(status === 403 ? 1 : 0);
});

it('audits the refusal as the client', async () => {
  await call('bot', '/leads');
  expect(denied.at(-1)).toMatchObject({
    actor_type: 'service',
    actor_id: 'lavin-bot',
    action: 'crm.lead.view',
    outcome: 'denied',
  });
});
