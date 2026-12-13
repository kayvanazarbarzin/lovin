// Auth, correlation id and problem+json through the real app and a real JWKS endpoint (local
// HTTP server serving freshly generated keys), as Keycloak serves them.
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildAccess, type AuthzPrincipal, type PermissionRow } from '@lavin/authz';
import type { FastifyInstance } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import type { AuditEntry, AuditStore } from './modules/audit/index.ts';

const ISSUER = 'http://keycloak.test/realms/lavin';
const TENANT = randomUUID();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface SigningKey {
  kid: string;
  privateKey: CryptoKey;
  jwk: JWK;
}

let keys: SigningKey[] = [];
let jwksRequests = 0;
let grantRows: PermissionRow[] = [];
let lastPrincipal: AuthzPrincipal | undefined;
const denied: AuditEntry[] = [];
const audit: AuditStore = {
  write: async (entry) => {
    denied.push(entry);
  },
  list: async () => ({ items: [], next_cursor: null }),
};

/** Real authz decision logic over in-memory binding rows. */
const authorizer = {
  access: async (principal: AuthzPrincipal) => {
    lastPrincipal = principal;
    return buildAccess({
      tenantId: principal.tenantId,
      org: null,
      rows: grantRows,
      fieldPolicies: [],
    });
  },
};

const leadRoutes: FastifyPluginAsyncZod = async (api) => {
  api.get('/leads', { config: { permission: 'crm.lead.view' } }, () => ({ leads: [] }));
};

function grantRow(effect: 'allow' | 'deny'): PermissionRow {
  return {
    permission: 'crm.lead.view',
    effect,
    permissionScope: 'tenant',
    maxScope: 'global',
    bindingScope: 'tenant',
    bindingScopeId: null,
  };
}
let jwksServer: Server;
let app: FastifyInstance;

async function newKey(kid: string): Promise<SigningKey> {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  return {
    kid,
    privateKey,
    jwk: { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' },
  };
}

interface TokenOptions {
  claims?: Record<string, unknown>;
  key?: SigningKey;
  issuer?: string;
  audience?: string[];
  expiresAt?: number;
}

async function token(options: TokenOptions = {}): Promise<string> {
  const key = options.key ?? keys[0];
  if (!key) throw new Error('no signing key');
  return new SignJWT({ typ: 'Bearer', tenant_id: TENANT, name: 'Sara Test', ...options.claims })
    .setProtectedHeader({ alg: 'RS256', kid: key.kid })
    .setIssuer(options.issuer ?? ISSUER)
    .setAudience(options.audience ?? ['lavin-api', 'account'])
    .setSubject(randomUUID())
    .setIssuedAt()
    .setExpirationTime(options.expiresAt ?? '5m')
    .sign(key.privateKey);
}

function me(authorization?: string, headers: Record<string, string> = {}) {
  return app.inject({
    url: '/api/v1/me',
    headers: authorization ? { authorization, ...headers } : headers,
  });
}

beforeAll(async () => {
  keys = [await newKey('k1')];
  jwksServer = createServer((_request, response) => {
    jwksRequests += 1;
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ keys: keys.map((key) => key.jwk) }));
  }).listen(0, '127.0.0.1');
  await once(jwksServer, 'listening');
  const { port } = jwksServer.address() as AddressInfo;
  const verifyToken = createTokenVerifier({
    issuer: ISSUER,
    audience: 'lavin-api',
    jwksUrl: `http://127.0.0.1:${port}/certs`,
    jwksCooldownMs: 0,
  });
  app = await buildApp({
    verifyToken,
    authorizer,
    audit,
    readiness: {},
    issuer: ISSUER,
    modules: [leadRoutes],
  });
  app.get('/boom', { config: { permission: 'public' } }, () => {
    throw new Error('secret internals');
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  jwksServer?.close();
});

describe('authentication', () => {
  it('request without token → 401 problem+json with correlation_id', async () => {
    const response = await me();
    expect(response.statusCode).toBe(401);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(response.headers['www-authenticate']).toBe('Bearer');
    const body = response.json();
    expect(body).toMatchObject({ status: 401, code: 'AUTHN_REQUIRED', title: 'Unauthorized' });
    expect(body.correlation_id).toMatch(UUID);
    expect(response.headers['x-correlation-id']).toBe(body.correlation_id);
  });

  it('valid access token → /me with tenant_id', async () => {
    const response = await me(`Bearer ${await token()}`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      display_name: 'Sara Test',
      locale: 'fa',
      week_start: 'saturday',
      tenant_id: TENANT,
      teams: [],
      permissions: {},
    });
  });

  it.each<[string, () => Promise<string>]>([
    ['expired', () => token({ expiresAt: Math.floor(Date.now() / 1000) - 60 })],
    ['wrong issuer', () => token({ issuer: 'http://evil.test/realms/lavin' })],
    ['wrong audience', () => token({ audience: ['lavin-web'] })],
    ['refresh token type', () => token({ claims: { typ: 'Refresh' } })],
    ['no tenant_id', () => token({ claims: { tenant_id: undefined } })],
    ['unknown signing key', async () => token({ key: await newKey('k1') })],
    ['not a JWT', async () => 'abc.def.ghi'],
  ])('rejects a token with %s → 401', async (_case, make) => {
    const response = await me(`Bearer ${await make()}`);
    expect(response.statusCode).toBe(401);
    expect(response.json().code).toBe('AUTHN_REQUIRED');
  });

  it('accepts a rotated signing key after one JWKS refetch', async () => {
    const rotated = await newKey('k2');
    keys = [rotated, ...keys];
    const before = jwksRequests;
    const response = await me(`Bearer ${await token({ key: rotated })}`);
    expect(response.statusCode).toBe(200);
    expect(jwksRequests).toBe(before + 1);
  });

  it('JWKS unreachable → 503 AUTHN_UNAVAILABLE, not 401', async () => {
    const offline = await buildApp({
      verifyToken: createTokenVerifier({
        issuer: ISSUER,
        audience: 'lavin-api',
        jwksUrl: 'http://127.0.0.1:9/certs',
      }),
      authorizer,
      audit,
      readiness: {},
      issuer: ISSUER,
    });
    const response = await offline.inject({
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${await token()}` },
    });
    await offline.close();
    expect(response.statusCode).toBe(503);
    expect(response.json().code).toBe('AUTHN_UNAVAILABLE');
  });
});

describe('authorization (permission guard)', () => {
  const leads = async (claims: Record<string, unknown> = {}) =>
    app.inject({
      url: '/api/v1/leads',
      headers: { authorization: `Bearer ${await token({ claims })}` },
    });

  it('no token → 401 before any authorization', async () => {
    expect((await app.inject({ url: '/api/v1/leads' })).statusCode).toBe(401);
  });

  it('valid token without the permission → 403 AUTHZ_DENIED problem+json', async () => {
    grantRows = [];
    const response = await leads();
    expect(response.statusCode).toBe(403);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(response.json()).toMatchObject({ code: 'AUTHZ_DENIED', status: 403 });
    expect(response.json().correlation_id).toMatch(UUID);
    expect(denied.at(-1)).toMatchObject({
      outcome: 'denied',
      action: 'crm.lead.view',
      correlation_id: response.json().correlation_id,
    });
  });

  it('granted permission → handler runs', async () => {
    grantRows = [grantRow('allow')];
    const response = await leads();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ leads: [] });
  });

  it('explicit deny beats the allow → 403', async () => {
    grantRows = [grantRow('allow'), grantRow('deny')];
    expect((await leads()).statusCode).toBe(403);
  });

  it('user tokens are user principals with their client id', async () => {
    grantRows = [grantRow('allow')];
    await leads({ azp: 'lavin-web', groups: ['lavin-sales'] });
    expect(lastPrincipal).toMatchObject({
      kind: 'user',
      clientId: 'lavin-web',
      groups: ['lavin-sales'],
    });
  });

  it('principal_type service (Keycloak scope lavin-service) → service principal', async () => {
    await leads({ azp: 'lavin-worker', principal_type: 'service' });
    expect(lastPrincipal).toMatchObject({ kind: 'service', clientId: 'lavin-worker' });
  });

  it('principal_type plugin (a plugin client, T-545) → service principal', async () => {
    await leads({ azp: 'plugin.acme.lead-sync.t1', principal_type: 'plugin' });
    expect(lastPrincipal).toMatchObject({
      kind: 'service',
      clientId: 'plugin.acme.lead-sync.t1',
    });
  });

  it.each([
    ['service without azp', { principal_type: 'service' }],
    ['plugin without azp', { principal_type: 'plugin' }],
    ['unknown principal_type', { azp: 'lavin-web', principal_type: 'admin' }],
  ])('rejects %s → 401', async (_case, claims) => {
    expect((await leads(claims)).statusCode).toBe(401);
  });
});

describe('correlation id and errors', () => {
  it('reuses a valid incoming X-Correlation-ID and replaces an invalid one', async () => {
    const id = randomUUID();
    expect((await me(undefined, { 'x-correlation-id': id })).json().correlation_id).toBe(id);
    const replaced = (await me(undefined, { 'x-correlation-id': 'not-a-uuid' })).json();
    expect(replaced.correlation_id).toMatch(UUID);
  });

  it('unknown route → 404 problem+json', async () => {
    const response = await app.inject({ url: '/api/v1/nothing-here' });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: 'NOT_FOUND', status: 404 });
  });

  it('unexpected error → 500 problem+json without internals', async () => {
    const response = await app.inject({ url: '/boom' });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(response.body).not.toMatch(/secret internals|at .*\.ts/);
  });

  it('refuses to register a route that declares no permission (default deny)', async () => {
    const fresh = await buildApp({
      verifyToken: async () => ({ ok: false, reason: 'invalid' }),
      authorizer,
      audit,
      readiness: {},
      issuer: ISSUER,
    });
    expect(() => fresh.get('/open', () => 'x')).toThrow(/no permission/);
    await fresh.close();
  });
});

describe('OpenAPI', () => {
  it('serves the document generated from Zod with x-permission per operation', async () => {
    const response = await app.inject({
      url: '/api/v1/openapi.json',
      headers: { authorization: `Bearer ${await token()}` },
    });
    const document = response.json();
    expect(document.servers).toEqual([{ url: '/api/v1' }]);
    expect(document.paths['/me'].get['x-permission']).toBe('authenticated');
    expect(Object.keys(document.paths)).not.toContain('/health/ready');
  });
});
