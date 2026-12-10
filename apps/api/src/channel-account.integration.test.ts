// @integration — T-202 / AT-14 on a migrated database with the real permission matrix: channel
// account versions are tested before they become active; a failed test keeps the previous version,
// rollback restores a tested one, and the bot token never appears in a response, log line, audit
// row or outbox payload. Connection tests run against a local Bot API stand-in. T-354: mail accounts
// (POP3, Exchange OAuth2) report each step; their passwords and client secrets stay out of everything.
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { Writable } from 'node:stream';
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
  type TestPerson as Person,
} from '@lavin/test-kit';
import type { FastifyInstance, InjectOptions } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { channelRoutes } from './modules/channels/index.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const otherTenant = randomUUID();
const issuer = await createTestIssuer();
const kek = kekFromBytes(randomBytes(32));
const botToken = () => `${randomBytes(3).readUIntBE(0, 3)}:${randomBytes(20).toString('hex')}`;
const GOOD = botToken();
const BAD = botToken();
const NEXT = botToken();
const MAIL_SECRET = randomBytes(12).toString('hex');
const logs: string[] = [];
const bodies: string[] = [];
const sends: string[] = [];
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
let bale: Server;
let people: Record<'admin' | 'viewer' | 'stranger', Person>;

/** Bot API stand-in: every token but BAD is a live bot; sendMessage is counted. */
async function startBale() {
  bale = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      const dead = request.url?.includes(BAD);
      if (!dead && request.url?.endsWith('/sendMessage')) sends.push(request.url);
      const reply = dead
        ? { ok: false, error_code: 401, description: 'Unauthorized' }
        : { ok: true, result: { id: 9, message_id: 5 } };
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((done) => bale.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(bale.address() as AddressInfo).port}`;
}

async function call(who: Person, options: InjectOptions) {
  const response = await app.inject({
    ...options,
    url: '/api/v1' + String(options.url),
    headers: who.headers,
  });
  bodies.push(response.body);
  return response;
}

const create = (who: Person, token = GOOD) =>
  call(who, {
    method: 'POST',
    url: '/channels/accounts',
    payload: { provider: 'bale', display_name: 'بات فروش', credentials: { token } },
  });
const update = (who: Person, id: string, token?: string) =>
  call(who, {
    method: 'PUT',
    url: `/channels/accounts/${id}`,
    payload: { display_name: 'بات فروش', ...(token ? { credentials: { token } } : {}) },
  });
const test = (who: Person, id: string, recipient?: string) =>
  call(who, {
    method: 'POST',
    url: `/channels/accounts/${id}/test`,
    payload: recipient ? { test_recipient: recipient } : {},
  });
const rollback = (who: Person, id: string, version: number) =>
  call(who, { method: 'POST', url: `/channels/accounts/${id}/rollback`, payload: { version } });

async function versions(id: string) {
  const { rows } = await pool.query<{ version: number; state: string }>(
    'SELECT version, state FROM chnl.account_version WHERE account_id = $1 ORDER BY version',
    [id],
  );
  return rows.map((row) => `${row.version}:${row.state}`);
}

beforeAll(async () => {
  database = await startLavinDatabase();
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  pool = new pg.Pool(database.app);
  await pool.query(
    "INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'one', 'یک'), ($2, 'two', 'دو')",
    [tenant, otherTenant],
  );
  const person = (role: string, tenantId = tenant) =>
    createPerson(pool, issuer, { tenantId, role });
  people = {
    admin: await person('system_admin'),
    viewer: await person('viewer'),
    stranger: await person('system_admin', otherTenant),
  };
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      logs.push(chunk.toString('utf8'));
      done();
    },
  });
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
    logger: { level: 'debug', stream },
    modules: [
      channelRoutes({
        pool,
        audit,
        kek,
        publicUrl: 'https://channels.lavin.test',
        connection: { baseUrls: { bale: await startBale() } },
      }),
    ],
  });
});

afterAll(async () => {
  await app?.close();
  bale?.close();
  await pool?.end();
  await database?.container.stop();
});

describe('channel account versions (AT-14)', () => {
  it('test-and-activate, a failed test keeps the active version, rollback restores', async () => {
    const created = await create(people.admin);
    expect(created.statusCode).toBe(201);
    const account = created.json<{ id: string; status: string; pending_version: number }>();
    expect(account).toMatchObject({ status: 'disabled', pending_version: 1, version: 0 });
    expect(created.json<{ webhook_url: string }>().webhook_url).toMatch(
      /^https:\/\/channels\.lavin\.test\/api\/v1\/channels\/bale\/webhook\/[\w-]{43}$/,
    );

    const first = await test(people.admin, account.id, '4242');
    expect(first.json()).toMatchObject({ ok: true, version: 1, state: 'active' });
    const active = first.json<{ account: Record<string, unknown> }>().account;
    expect(active).toMatchObject({ status: 'active', version: 1, pending_version: null });
    expect(active['capabilities']).toMatchObject({
      text: { supported: true, verified_at: expect.any(String) },
      webhook: { supported: true, verified_at: expect.any(String) },
    });
    expect(sends).toHaveLength(1);

    expect((await update(people.admin, account.id, BAD)).json()).toMatchObject({
      version: 1,
      pending_version: 2,
    });
    const failed = await test(people.admin, account.id, '4242');
    expect(failed.json()).toMatchObject({ ok: false, version: 2, state: 'failed' });
    const kept = failed.json<{ account: Record<string, unknown> }>().account;
    expect(kept).toMatchObject({ status: 'active', version: 1 });
    expect(kept['credential_fingerprint']).toBe(active['credential_fingerprint']);
    expect(sends).toHaveLength(1);
    const { rows } = await pool.query<{
      outcome: string;
      changes: { after: { status: string } };
    }>(
      `SELECT outcome, changes FROM logs.audit_event
        WHERE entity_type = 'channels.account' AND entity_id = $1 ORDER BY occurred_at, id`,
      [account.id],
    );
    expect(rows.map((row) => `${row.changes.after.status}:${row.outcome}`)).toEqual([
      'pending:success',
      'active:success',
      'pending:success',
      'failed:error',
    ]);

    await update(people.admin, account.id, NEXT);
    const unverified = await test(people.admin, account.id);
    expect(unverified.json()).toMatchObject({ ok: true, version: 3, state: 'active' });
    expect(unverified.json<{ account: { capabilities: object } }>().account.capabilities).toEqual(
      expect.objectContaining({ text: { supported: true, verified_at: null } }),
    );
    expect(await versions(account.id)).toEqual(['1:superseded', '2:failed', '3:active']);

    expect((await rollback(people.admin, account.id, 2)).statusCode).toBe(409);
    const restored = await rollback(people.admin, account.id, 1);
    expect(restored.json()).toMatchObject({ version: 1, status: 'active' });
    expect(restored.json<{ credential_fingerprint: string }>().credential_fingerprint).toBe(
      active['credential_fingerprint'],
    );
    expect(await versions(account.id)).toEqual(['1:active', '2:failed', '3:superseded']);
    expect(await test(people.admin, account.id).then((r) => r.statusCode)).toBe(409);
  });

  it('a token never appears in any response, log line, audit row or outbox payload', async () => {
    const audit = await pool.query<{ row: string }>(
      'SELECT row_to_json(a)::text AS row FROM logs.audit_event a',
    );
    const outbox = await pool.query<{ row: string }>(
      "SELECT row_to_json(o)::text AS row FROM evnt.outbox o WHERE event_type LIKE 'channel.%'",
    );
    expect(outbox.rows.length).toBeGreaterThanOrEqual(6);
    const everything = [...bodies, ...logs, ...audit.rows, ...outbox.rows].map((row) =>
      typeof row === 'string' ? row : row.row,
    );
    for (const token of [GOOD, BAD, NEXT]) {
      const secretPart = token.split(':')[1] ?? token;
      expect(everything.filter((text) => text.includes(secretPart))).toEqual([]);
    }
  });

  it('viewer → 403, other tenant → 404, list is tenant-scoped', async () => {
    const id = (await create(people.admin)).json<{ id: string }>().id;
    expect((await create(people.viewer)).statusCode).toBe(403);
    expect((await call(people.viewer, { url: '/channels/accounts' })).statusCode).toBe(403);
    expect((await update(people.viewer, id, GOOD)).statusCode).toBe(403);
    expect((await test(people.viewer, id)).statusCode).toBe(403);
    expect((await update(people.stranger, id, GOOD)).statusCode).toBe(404);
    expect((await test(people.stranger, id)).statusCode).toBe(404);
    expect((await rollback(people.stranger, id, 1)).statusCode).toBe(404);
    const theirs = await call(people.stranger, { url: '/channels/accounts' });
    expect(theirs.json()).toEqual([]);
    const ours = await call(people.admin, { url: '/channels/accounts' });
    expect(ours.json<{ id: string }[]>().map((row) => row.id)).toContain(id);
    expect(await versions(id)).toEqual(['1:pending']);
  });

  it('T-354: mail accounts report each step; deny; password and client secret never leak', async () => {
    const probe = createServer().listen(0, '127.0.0.1');
    await new Promise((done) => probe.once('listening', done));
    const { port } = probe.address() as AddressInfo;
    await new Promise((done) => probe.close(done)); // nothing listens: connect is refused
    const local = { host: '127.0.0.1', port, secure: false, user: 'support@lavin.test' };
    const pop3 = { ...local, password: MAIL_SECRET, leave_on_server: true };
    const mail = (credentials: object) => ({
      method: 'POST' as const,
      url: '/channels/accounts',
      payload: { provider: 'email', display_name: 'ایمیل', credentials },
    });
    const box = { from: local.user, smtp: { ...local, password: MAIL_SECRET }, pop3 };
    const created = await call(people.admin, mail(box));
    expect(created.statusCode).toBe(201);
    const id = created.json<{ id: string }>().id;
    expect((await call(people.viewer, mail(box))).statusCode).toBe(403);
    expect((await test(people.viewer, id)).statusCode).toBe(403);
    expect((await test(people.stranger, id)).statusCode).toBe(404);
    const result = await test(people.admin, id);
    const checks = result.json<{ checks: { name: string; ok: boolean }[] }>().checks;
    expect(checks.map((check) => `${check.name}:${check.ok}`)).toEqual([
      'smtp.dns:true',
      'smtp.connect:false',
      'pop3.dns:true',
      'pop3.connect:false',
    ]);
    expect(await versions(id)).toEqual(['1:failed']);
    const app = { type: 'oauth2', tenant: '../common', client_id: 'c', client_secret: MAIL_SECRET };
    const exchange = {
      from: local.user,
      auth: app,
      smtp: local,
      pop3: { ...local, leave_on_server: false },
    };
    expect((await call(people.admin, mail(exchange))).statusCode).toBe(400);
    const valid = { ...exchange, auth: { ...app, tenant: 'contoso.onmicrosoft.com' } };
    expect((await call(people.admin, mail(valid))).statusCode).toBe(201);
    const audit = await pool.query<{ row: string }>(
      'SELECT row_to_json(a)::text AS row FROM logs.audit_event a',
    );
    const outbox = await pool.query<{ row: string }>(
      'SELECT row_to_json(o)::text AS row FROM evnt.outbox o',
    );
    const everything = [
      ...bodies,
      ...logs,
      ...[...audit.rows, ...outbox.rows].map((row) => row.row),
    ];
    expect(everything.filter((entry) => entry.includes(MAIL_SECRET))).toEqual([]);
  });
});
