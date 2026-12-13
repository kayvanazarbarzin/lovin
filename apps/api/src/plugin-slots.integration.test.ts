// @integration — T-547 plugin UI slots on the real permission matrix (DB only; the lead and deal
// panels check the record through the CRM adapter, covered by the web e2e). A case panel opens only
// for a person who may see the case (allow, cross-team 404, no permission 404, all audited); the
// settings section only for a tenant-wide iam.role.manage holder; a nav entry only for a holder of
// one of the plugin's approved permissions; a disabled plugin or one without pages shows nowhere;
// a plugin (service) token gets no frame but may read the keys; the context token verifies against
// the JWKS with the plugin's client id as audience and the person, slot and record as claims.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import { kekFromBytes } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
  type TestPerson,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import { createLocalJWKSet, jwtVerify } from 'jose';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import {
  CONTEXT_ISSUER,
  CONTEXT_TOKEN_TYPE,
  contextKeys,
  pluginClientId,
  pluginRoutes,
} from './modules/plugins/index.ts';

disableRyukOnWindows();
const NOTES = 'acme.case-notes';
const ORIGIN = 'https://notes.plugins.example.ir';
const kek = kekFromBytes(Buffer.alloc(32, 9));

let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
let tenant: string;
let caseId: string;
let people: Record<'supervisor' | 'stranger' | 'brand' | 'admin' | 'teamAdmin', TestPerson>;
let plugin: { headers: { authorization: string } };

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

interface Install {
  slots: string[];
  ui: { origin: string; port: number } | null;
  on: boolean;
}

async function install(id: string, spec: Install) {
  const key = `sha256:${'c'.repeat(64)}`;
  await pool.query(
    `INSERT INTO conf.plugin (id, version, publisher, publisher_key, image_digest, license, manifest,
                              client_jwk, ui_origin, ui_port)
     VALUES ($1, '1.0.0', 'acme', $2, $2, 'MIT', $3, '{}', $4, $5)`,
    [
      id,
      key,
      JSON.stringify({ name: `افزونهٔ ${id}`, slots: spec.slots }),
      spec.ui?.origin,
      spec.ui?.port,
    ],
  );
  const role = spec.on
    ? await one(
        "INSERT INTO auth.role (tenant_id, key, name_fa) VALUES ($1, $2, 'x') RETURNING id",
        [tenant, `service.plugin.${id}`],
      )
    : null;
  await pool.query(
    `INSERT INTO conf.plugin_tenant (tenant_id, plugin_id, enabled, plugin_version, permissions,
                                     scope_type, client_id, role_id, requested_by, approved_by, changed_by)
     VALUES ($1, $2, $3, '1.0.0', '{support.case.view}', 'tenant', $4, $5, $6, $7, $7)`,
    [tenant, id, spec.on, pluginClientId(id, tenant), role, randomUUID(), randomUUID()],
  );
}

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  tenant = randomUUID();
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'lavin', 'لاوین')", [
    tenant,
  ]);
  const unit = await one(
    "INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, 'پشتیبانی') RETURNING id",
    [tenant],
  );
  const team = (name: string) =>
    one(
      'INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id',
      [tenant, unit, name],
    );
  const [own, other] = [await team('تیم ۱'), await team('تیم ۲')];
  const person = (role: string, extra: object = {}) =>
    createPerson(pool, issuer, { tenantId: tenant, role, businessUnitId: unit, ...extra });
  people = {
    supervisor: await person('support_supervisor', { teams: [own] }),
    stranger: await person('support_supervisor', { teams: [other] }),
    brand: await person('brand_approver', { teams: [own] }),
    admin: await person('security_admin'),
    teamAdmin: await person('security_admin', { scope: { type: 'team', id: own } }),
  };
  caseId = await one(
    `INSERT INTO care.ticket (tenant_id, title, source, team_id, business_unit_id)
     VALUES ($1, 'پرونده', 'phone', $2, $3) RETURNING id`,
    [tenant, own, unit],
  );
  const slots = ['case.panel', 'settings.section', 'nav.entry'];
  await install(NOTES, { slots, ui: { origin: ORIGIN, port: 9101 }, on: true });
  const off = { origin: 'https://off.example.ir', port: 9102 };
  await install('acme.off', { slots: ['case.panel'], ui: off, on: false });
  await install('acme.headless', { slots: [], ui: null, on: true });
  const token = await issuer.token(randomUUID(), {
    tenant_id: tenant,
    azp: pluginClientId(NOTES, tenant),
    principal_type: 'plugin',
  });
  plugin = { headers: { authorization: `Bearer ${token}` } };
}

beforeAll(async () => {
  database = await startLavinDatabase();
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (tx) => {
    await migrate(tx, MIGRATIONS_DIR);
    await seedMatrix(tx, matrix);
  });
  pool = new pg.Pool(database.app);
  const issuer = await createTestIssuer();
  await seed(issuer);
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [
      pluginRoutes({
        pool,
        audit,
        directory: null,
        ui: { keys: contextKeys(pool, kek), crm: null },
      }),
    ],
  });
}, 600_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await database?.container.stop();
}, 120_000);

const get = (who: { headers: { authorization: string } }, url: string) =>
  app.inject({ method: 'GET', url: `/api/v1${url}`, headers: who.headers });
const slot = (who: { headers: { authorization: string } }, query: string) =>
  get(who, `/plugins/ui/slots?${query}`);
const denied = async (who: TestPerson) =>
  (
    await pool.query<{ action: string }>(
      "SELECT action FROM logs.audit_event WHERE outcome = 'denied' AND actor_id = $1",
      [who.id],
    )
  ).rows.map((row) => row.action);

describe('plugin UI slots (T-547)', () => {
  it('lists the page origins of enabled plugins, and nav entries by approved permission', async () => {
    const view = await get(people.supervisor, '/plugins/ui');
    expect(view.statusCode).toBe(200);
    expect(view.json()).toEqual({
      origins: [ORIGIN],
      nav: [{ plugin_id: NOTES, name: `افزونهٔ ${NOTES}` }],
    });
    expect((await get(people.brand, '/plugins/ui')).json().nav).toEqual([]);
    expect((await slot(people.brand, 'slot=nav.entry')).json().frames).toEqual([]);
    expect((await slot(people.supervisor, 'slot=nav.entry')).json().frames).toHaveLength(1);
  });

  it('opens a case panel with a context token that verifies against the JWKS', async () => {
    const response = await slot(people.supervisor, `slot=case.panel&record_id=${caseId}`);
    expect(response.statusCode).toBe(200);
    const [frame, ...rest] = response.json().frames;
    expect(rest).toEqual([]);
    expect(frame).toMatchObject({
      plugin_id: NOTES,
      origin: ORIGIN,
      src: `${ORIGIN}/slots/case.panel`,
    });
    const keys = (await get(plugin, '/plugins/context-keys')).json();
    expect(JSON.stringify(keys)).not.toContain('"d"');
    const { payload, protectedHeader } = await jwtVerify(frame.token, createLocalJWKSet(keys), {
      issuer: CONTEXT_ISSUER,
      audience: pluginClientId(NOTES, tenant),
      typ: CONTEXT_TOKEN_TYPE,
      algorithms: ['ES256'],
    });
    expect(protectedHeader.kid).toBe(keys.keys[0].kid);
    expect(payload).toMatchObject({
      sub: people.supervisor.id,
      tenant_id: tenant,
      slot: 'case.panel',
      record: { type: 'case', id: caseId },
    });
    expect(Number(payload.exp) - Number(payload.iat)).toBe(300);
    expect(new Date(frame.expires_at).getTime()).toBe(Number(payload.exp) * 1000);
    const again = await contextKeys(pool, kek).jwks(tenant);
    expect(again.keys[0]?.kid).toBe(keys.keys[0].kid);
  });

  it('refuses a case outside the scope or without the permission, audited', async () => {
    for (const who of [people.stranger, people.brand]) {
      const response = await slot(who, `slot=case.panel&record_id=${caseId}`);
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('NOT_FOUND');
      expect(await denied(who)).toContain('support.case.view');
    }
    const missing = await slot(people.supervisor, `slot=case.panel&record_id=${randomUUID()}`);
    expect(missing.statusCode).toBe(404);
  });

  it('checks the query: a record panel needs a record, other slots take none', async () => {
    expect((await slot(people.supervisor, 'slot=case.panel')).statusCode).toBe(400);
    expect((await slot(people.admin, `slot=settings.section&record_id=${caseId}`)).statusCode).toBe(
      400,
    );
    expect((await slot(people.supervisor, 'slot=chat.panel')).statusCode).toBe(400);
    const none = await slot(people.supervisor, `slot=lead.panel&record_id=${randomUUID()}`);
    expect(none.json()).toEqual({ frames: [] });
  });

  it('shows the settings section only to a tenant-wide plugin manager', async () => {
    const response = await slot(people.admin, 'slot=settings.section');
    expect(response.statusCode).toBe(200);
    const [frame] = response.json().frames;
    expect(frame.src).toBe(`${ORIGIN}/slots/settings.section`);
    const keys = createLocalJWKSet((await get(people.admin, '/plugins/context-keys')).json());
    const { payload } = await jwtVerify(frame.token, keys, {
      audience: pluginClientId(NOTES, tenant),
    });
    expect(payload.record).toBeUndefined();
    for (const who of [people.teamAdmin, people.supervisor]) {
      expect((await slot(who, 'slot=settings.section')).statusCode).toBe(403);
      expect(await denied(who)).toContain('iam.role.manage');
    }
  });

  it('gives a plugin token no frame, and nothing to anyone once the plugin is disabled', async () => {
    expect((await slot(plugin, 'slot=nav.entry')).statusCode).toBe(403);
    expect((await get(plugin, '/plugins/context-keys')).statusCode).toBe(200);
    await pool.query(
      'UPDATE conf.plugin_tenant SET enabled = false, role_id = NULL WHERE plugin_id = $1',
      [NOTES],
    );
    expect((await get(people.supervisor, '/plugins/ui')).json()).toEqual({ origins: [], nav: [] });
    const panel = await slot(people.supervisor, `slot=case.panel&record_id=${caseId}`);
    expect(panel.json()).toEqual({ frames: [] });
  });
});
