// @integration — T-218 / AT-18 call recording links on a migrated database with the real permission
// matrix and real SeaweedFS. A permitted caller gets a one-time link (≤ 5 minutes) that serves the
// decrypted audio once; an id of another tenant, a call outside the caller's own or team scope, a
// caller without the permission and a caller whose allow is overridden by an explicit deny all get the
// same 404 with a `denied` audit row and no link. The retention job removes expired copies and
// keeps the audit trail.
import { randomBytes, randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { objectStore, sealFile, type ObjectStore } from '@lavin/files';
import { kekFromBytes } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  startSeaweed,
  type StartedSeaweed,
  type TestIssuer,
  type TestPerson,
} from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { ctiRoutes, purgeExpiredRecordings } from './modules/cti/index.ts';
import { seedTeams } from './test-support/call-transcripts.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const kek = kekFromBytes(randomBytes(32));
const AUDIO = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt صدای تماس');
const tenant = randomUUID();
const otherTenant = randomUUID();
let close: () => Promise<void>;
let pool: pg.Pool;
let store: ObjectStore;
let seaweed: StartedSeaweed;
let app: Awaited<ReturnType<typeof buildApp>>;
type Role =
  | 'reviewer'
  | 'downloader'
  | 'own'
  | 'operator'
  | 'denied'
  | 'overridden'
  | 'supervisor'
  | 'otherTeam';
let people: Record<Role, TestPerson>;
let recordings: { mine: string; colleague: string; other: string; waiting: string };

/** A tenant-only template role (tests only) with the given recording permissions. */
async function role(key: string, permissions: string[], scope: 'tenant' | 'own') {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO auth.role (tenant_id, key, name_fa, is_template) VALUES (NULL, $1, $1, true)
     RETURNING id`,
    [key],
  );
  for (const permission of permissions)
    await pool.query(
      `INSERT INTO auth.role_permission (role_id, permission_key, effect, default_scope)
       VALUES ($1, $2, 'allow', $3)`,
      [rows[0]?.id, permission, scope],
    );
}

async function seedTenant(id: string) {
  await pool.query('INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, $2, $2)', [id, id]);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO call.pbx_connection (tenant_id, name, host, port, tls, inbound_contexts)
     VALUES ($1, 'PBX', 'pbx-a', 5038, false, '{from-trunk}') RETURNING id`,
    [id],
  );
  return rows[0]?.id ?? '';
}

/** A finished call of `agent` with a recording; sealed in the store unless `pbx`. */
async function recording(input: { tenant: string; connection: string; agent: string | null }) {
  const { rows: calls } = await pool.query<{ id: string }>(
    `INSERT INTO call.call (tenant_id, connection_id, linkedid, direction, agent_user_id, started_at,
       ended_at) VALUES ($1, $2, $3, 'inbound', $4, now() - interval '5 minutes', now())
     RETURNING id`,
    [input.tenant, input.connection, `${Date.now()}.${randomBytes(2).readUInt16BE()}`, input.agent],
  );
  const id = randomUUID();
  const locator = `${input.tenant}/recordings/${id}`;
  const sealed = sealFile(kek, AUDIO, locator);
  await store.put(locator, sealed.body, 'application/octet-stream');
  await pool.query(
    `INSERT INTO call.recording (id, tenant_id, call_id, storage, locator, retain_until, kek_id,
       wrapped_dek) VALUES ($1, $2, $3, 'object_store', $4, now() + interval '180 days', $5, $6)`,
    [id, input.tenant, calls[0]?.id, locator, sealed.kekId, sealed.wrappedKey],
  );
  return id;
}

async function seedPeople(issuer: TestIssuer) {
  await role('recording_reviewer', ['cti.recording.view'], 'tenant');
  await role('recording_downloader', ['cti.recording.view', 'cti.recording.download'], 'tenant');
  await role('recording_own', ['cti.recording.view'], 'own');
  const person = (key: string) => createPerson(pool, issuer, { tenantId: tenant, role: key });
  const teams = await seedTeams(pool, tenant);
  // The matrix's support_supervisor holds cti.recording.view on its team (T-522): the call's agent
  // must be in it.
  const supervisor = (team: string) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role: 'support_supervisor',
      teams: [team],
    });
  people = {
    reviewer: await person('recording_reviewer'),
    downloader: await person('recording_downloader'),
    own: await person('recording_own'),
    operator: await createPerson(pool, issuer, {
      tenantId: tenant,
      role: 'cti_operator',
      teams: [teams.support, teams.night],
    }),
    denied: await person('security_admin'),
    overridden: await person('recording_reviewer'),
    supervisor: await supervisor(teams.support),
    otherTeam: await supervisor(teams.sales),
  };
  // Explicit deny (security_admin: cti.recording.view = X) beats the reviewer's allow.
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type)
     SELECT $1, 'user', $2, id, 'tenant' FROM auth.role WHERE tenant_id IS NULL AND key = $3`,
    [tenant, people.overridden.id, 'security_admin'],
  );
}

beforeAll(async () => {
  const started = await startMigratedDatabase(6);
  pool = started.pool;
  seaweed = await startSeaweed();
  store = objectStore({ ...seaweed, bucket: 'lavin' });
  await store.ensureBucket();
  const [connection, otherConnection] = [await seedTenant(tenant), await seedTenant(otherTenant)];
  const issuer = await createTestIssuer();
  await seedPeople(issuer);
  recordings = {
    mine: await recording({ tenant, connection, agent: people.own.id }),
    colleague: await recording({ tenant, connection, agent: people.operator.id }),
    other: await recording({ tenant: otherTenant, connection: otherConnection, agent: null }),
    waiting: await recording({ tenant, connection, agent: people.own.id }),
  };
  await pool.query("UPDATE call.recording SET storage = 'pbx' WHERE id = $1", [recordings.waiting]);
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
    modules: [ctiRoutes({ pool, audit, recordings: { kek, store } })],
  });
  close = async () => {
    await app.close();
    await pool.end();
    await Promise.all([started.database.container.stop(), seaweed.stop()]);
  };
}, 300_000);

afterAll(async () => {
  await close?.();
});

const issue = (who: TestPerson, id: string, disposition?: 'inline' | 'attachment') =>
  app.inject({
    method: 'POST',
    url: `/api/v1/cti/recordings/${id}/url`,
    headers: who.headers,
    ...(disposition ? { payload: { disposition } } : {}),
  });
const open = (url: string) => app.inject({ method: 'GET', url });
const audits = async (action: string, entity: string) =>
  (
    await pool.query<{ outcome: string; actor_id: string }>(
      'SELECT outcome, actor_id FROM logs.audit_event WHERE action = $1 AND entity_id = $2',
      [action, entity],
    )
  ).rows;

describe('T-218 / AT-18 recording links', () => {
  it('a permitted caller gets a 5-minute link that serves the audio once', async () => {
    const issued = await issue(people.reviewer, recordings.colleague);
    expect(issued.statusCode).toBe(200);
    const { url, expires_at } = issued.json();
    // the expiry is the database's now() + 5 min: measure on its clock (the Docker VM clock may lead)
    const { rows } = await pool.query<{ now: Date }>('SELECT now()');
    const lifetime = new Date(expires_at).getTime() - (rows[0]?.now.getTime() ?? 0);
    expect(lifetime).toBeGreaterThan(290_000);
    expect(lifetime).toBeLessThanOrEqual(300_000);
    const first = await open(url);
    expect(first.statusCode).toBe(200);
    expect(first.headers['content-type']).toBe('audio/wav');
    expect(first.headers['content-disposition']).toMatch(/^inline;/);
    expect(first.rawPayload.equals(AUDIO)).toBe(true);
    expect((await open(url)).statusCode).toBe(404);
    expect(await audits('cti.recording.link_issued', recordings.colleague)).toEqual([
      { outcome: 'success', actor_id: people.reviewer.id },
    ]);
    expect(await audits('cti.recording.link_used', recordings.colleague)).toHaveLength(1);
  });

  it('an expired link serves nothing', async () => {
    const { url } = (await issue(people.reviewer, recordings.mine)).json();
    await pool.query(
      "UPDATE call.recording_grant SET expires_at = now() - interval '1 second' WHERE used_at IS NULL",
    );
    expect((await open(url)).statusCode).toBe(404);
  });

  it('another tenant, agent or team, no permission or explicit deny → 404 + audit, no link', async () => {
    const refused: [Role, string][] = [
      ['reviewer', recordings.other],
      ['own', recordings.colleague],
      ['operator', recordings.colleague],
      ['denied', recordings.colleague],
      ['overridden', recordings.colleague],
      ['otherTeam', recordings.colleague],
      ['supervisor', recordings.mine],
    ];
    const grants = async () =>
      (await pool.query('SELECT count(*)::int AS n FROM call.recording_grant')).rows[0]?.n;
    const before = await grants();
    for (const [who, id] of refused) {
      const response = await issue(people[who], id);
      expect(response.statusCode, who).toBe(404);
      expect(response.json(), who).toMatchObject({ code: 'NOT_FOUND' });
      const denials = await audits('cti.recording.view', id);
      expect(denials, who).toContainEqual({ outcome: 'denied', actor_id: people[who].id });
    }
    expect(await grants()).toBe(before);
    expect((await issue(people.own, recordings.mine)).statusCode).toBe(200);
    expect((await issue(people.supervisor, recordings.colleague)).statusCode).toBe(200);
  });

  it('a download (attachment) needs cti.recording.download as well', async () => {
    expect((await issue(people.reviewer, recordings.mine, 'attachment')).statusCode).toBe(404);
    expect(await audits('cti.recording.download', recordings.mine)).toContainEqual({
      outcome: 'denied',
      actor_id: people.reviewer.id,
    });
    const issued = await issue(people.downloader, recordings.mine, 'attachment');
    expect(issued.statusCode).toBe(200);
    const served = await open(issued.json().url);
    expect(served.headers['content-disposition']).toMatch(/^attachment; filename="recording-/);
  });

  it('a recording not yet copied from the PBX → 409 RECORDING_NOT_READY', async () => {
    const response = await issue(people.reviewer, recordings.waiting);
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'RECORDING_NOT_READY' });
  });

  it('retention removes expired copies, keeps the audit and stops unused links', async () => {
    const { url } = (await issue(people.reviewer, recordings.mine)).json();
    await pool.query(
      "UPDATE call.recording SET retain_until = now() - interval '1 day' WHERE id = ANY($1)",
      [[recordings.mine, recordings.waiting]],
    );
    expect(await purgeExpiredRecordings({ pool, store })).toBe(false);
    await expect(store.get(`${tenant}/recordings/${recordings.mine}`)).rejects.toThrow();
    const { rows } = await pool.query(
      'SELECT id, deleted_at FROM call.recording WHERE id = ANY($1) AND deleted_at IS NOT NULL',
      [[recordings.mine, recordings.waiting]],
    );
    expect(rows).toHaveLength(2);
    expect(await audits('cti.recording.deleted', recordings.mine)).toEqual([
      { outcome: 'success', actor_id: 'recording-retention' },
    ]);
    expect(await audits('cti.recording.link_issued', recordings.mine)).not.toEqual([]);
    expect((await open(url)).statusCode).toBe(404);
    expect((await issue(people.reviewer, recordings.mine)).statusCode).toBe(404);
    expect(await purgeExpiredRecordings({ pool, store })).toBe(false);
  });
});
