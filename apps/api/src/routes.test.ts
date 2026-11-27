// Property over every operation (T-011): each one the API serves and each one in the contract
// names its permission (`x-permission`), that permission exists in the permission matrix, and the
// guard enforces it — no token → 401, token without the permission → 403, with it → passes.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { emptyAccess, parseMatrix, type Access, type AuthzPrincipal } from '@lavin/authz';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { buildApp } from './app.ts';
import type { Verification } from './auth.ts';

type Paths = Record<string, Record<string, { 'x-permission'?: string }>>;
interface Operation {
  method: string;
  path: string;
  permission: string | undefined;
}

const ROOT = resolve(import.meta.dirname, '../../..');
const matrix = parseMatrix(readFileSync(`${ROOT}/docs/security/permission-matrix.csv`, 'utf8'));
const KNOWN = new Set(['public', 'authenticated', ...matrix.permissions.map((p) => p.key)]);
const contract = parse(readFileSync(`${ROOT}/docs/api/openapi.yaml`, 'utf8')) as { paths: Paths };
const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete']);
const TOKEN = 'valid-test-token';

let grantEverything = false;
const allGranted: Access['grants'] = Object.fromEntries(
  matrix.permissions.map((permission) => [permission.key, [[]]]),
);

const app = await buildApp({
  verifyToken: async (token): Promise<Verification> =>
    token === TOKEN
      ? {
          ok: true,
          principal: {
            kind: 'user',
            issuedAt: Math.floor(Date.now() / 1000),
            subject: randomUUID(),
            tenantId: randomUUID(),
            roles: [],
            groups: [],
          },
        }
      : { ok: false, reason: 'invalid' },
  authorizer: {
    access: async (principal: AuthzPrincipal) => ({
      ...emptyAccess(principal.tenantId),
      grants: grantEverything ? allGranted : {},
    }),
  },
  readiness: {},
  audit: { write: async () => {}, list: async () => ({ items: [], next_cursor: null }) },
  issuer: 'http://keycloak.test/realms/lavin',
});
await app.ready();
const served = operations((app.swagger() as unknown as { paths: Paths }).paths);

afterAll(async () => {
  await app.close();
});

function operations(paths: Paths): Operation[] {
  return Object.entries(paths).flatMap(([path, item]) =>
    Object.entries(item)
      .filter(([method]) => METHODS.has(method))
      .map(([method, operation]) => ({ method, path, permission: operation['x-permission'] })),
  );
}

function call(operation: Operation, withToken: boolean) {
  const path = operation.path.replace(/\{[^}]+\}/g, () => randomUUID());
  return app.inject({
    method: operation.method.toUpperCase() as 'GET',
    url: `/api/v1${path}`,
    ...(withToken ? { headers: { authorization: `Bearer ${TOKEN}` } } : {}),
  });
}

const label = (operation: Operation) => `${operation.method.toUpperCase()} ${operation.path}`;

describe('every contract operation names a known permission', () => {
  const contracted = operations(contract.paths);
  it('contract is not empty', () => expect(contracted.length).toBeGreaterThan(30));
  it.each(contracted.map((operation) => [label(operation), operation] as const))(
    '%s',
    (_, operation) => {
      expect(KNOWN.has(operation.permission ?? '')).toBe(true);
    },
  );
});

describe.each(served.map((operation) => [label(operation), operation] as const))(
  'served %s',
  (_, operation) => {
    it('names a known permission', () => {
      expect(KNOWN.has(operation.permission ?? '')).toBe(true);
    });

    it.runIf(operation.permission !== 'public')('without a token → 401', async () => {
      expect((await call(operation, false)).statusCode).toBe(401);
    });

    it.runIf(operation.permission !== 'public' && operation.permission !== 'authenticated')(
      'without the permission → 403',
      async () => {
        grantEverything = false;
        expect((await call(operation, true)).statusCode).toBe(403);
      },
    );

    it.runIf(operation.permission !== 'public')(
      'with the permission → passes the guard',
      async () => {
        grantEverything = true;
        expect([401, 403]).not.toContain((await call(operation, true)).statusCode);
      },
    );
  },
);
