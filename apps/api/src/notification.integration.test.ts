// @integration — T-122 notification endpoints on a migrated DB with the real permission matrix:
// the fan-out consumer runs inbox-deduplicated; each user sees and marks only their own in-app
// notifications (another user's id → 404, a service client → 403); the SSE stream delivers a new
// notification to its recipient; preferences validate the Bale chat id and change who is notified.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import { createEvent, handleOnce } from '@lavin/events';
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
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { notificationFanout, notifyRoutes } from './modules/notify/index.ts';

disableRyukOnWindows();
const GROUP = 'lavin-support-supervisors';
const issuer = await createTestIssuer();
const tenant = randomUUID();
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
let base: string;
let supervisor: TestPerson;
let colleague: TestPerson;
let service: { authorization: string };

beforeAll(async () => {
  database = await startLavinDatabase();
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  pool = new pg.Pool({ ...database.app, max: 6 });
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'nt', 'اعلان')", [tenant]);
  supervisor = await createPerson(pool, issuer, { tenantId: tenant, role: 'support_supervisor' });
  colleague = await createPerson(pool, issuer, { tenantId: tenant, role: 'support_supervisor' });
  await pool.query(
    "UPDATE orgs.user_profile SET directory_groups = $2, email = username || '@lavin.test' WHERE id = ANY($1)",
    [[supervisor.id, colleague.id], [GROUP]],
  );
  const token = await issuer.token(randomUUID(), {
    tenant_id: tenant,
    principal_type: 'service',
    azp: 'lavin-worker',
  });
  service = { authorization: `Bearer ${token}` };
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
    modules: [notifyRoutes({ pool, audit })],
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/v1`;
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await database?.container.stop();
});

const call = (headers: { authorization: string }, path: string, init: RequestInit = {}) =>
  fetch(`${base}${path}`, {
    ...init,
    headers: { ...headers, ...(init.body ? { 'content-type': 'application/json' } : {}) },
  });

async function escalate(caseId = randomUUID()) {
  const event = createEvent({
    tenant_id: tenant,
    event_type: 'notification.requested.v1',
    schema_version: 1,
    aggregate_type: 'case',
    aggregate_id: caseId,
    aggregate_version: 1,
    correlation_id: randomUUID(),
    actor: { type: 'system', id: 'support-sla' },
    payload: { to_group: GROUP, case_id: caseId, reason: 'sla_breach', template: 'case.escalated' },
  });
  const options = { pool, consumer: 'notify-fanout', handler: notificationFanout() };
  expect(await handleOnce(options, event)).toBe(true);
  expect(await handleOnce(options, event)).toBe(false); // duplicate delivery
  return { caseId, eventId: event.event_id };
}

async function nextNotification(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const decoder = new TextDecoder();
  for (let buffer = ''; ;) {
    const { value, done } = await reader.read();
    if (done) throw new Error('stream ended');
    buffer += decoder.decode(value, { stream: true });
    const data = /event: notification\ndata: (.+)\n/u.exec(buffer)?.[1];
    if (data) return JSON.parse(data) as { id: string; text: string };
  }
}

describe('notifications (T-122)', () => {
  it('SSE delivers a new in-app notification to its recipient once', async () => {
    const stream = await call(supervisor.headers, '/notifications/stream');
    expect(stream.status).toBe(200);
    const reader = stream.body?.getReader();
    if (!reader) throw new Error('no SSE body');
    try {
      const { caseId } = await escalate();
      const notification = await nextNotification(reader);
      expect(notification.text).toContain(caseId);
    } finally {
      await reader.cancel();
    }
  });

  it('lists and marks only the caller’s own notifications', async () => {
    const { eventId } = await escalate();
    const rows = await pool.query<{ channel: string; status: string; skip_reason: string | null }>(
      'SELECT channel, status, skip_reason FROM chnl.notification WHERE request_event_id = $1 AND user_id = $2 ORDER BY channel',
      [eventId, supervisor.id],
    );
    // No notify.email_account configured: email is recorded as skipped, not lost silently.
    expect(rows.rows).toEqual([
      { channel: 'email', status: 'skipped', skip_reason: 'no_account' },
      { channel: 'in_app', status: 'delivered', skip_reason: null },
    ]);
    const list = await call(supervisor.headers, '/notifications?unread=true');
    expect(list.status).toBe(200);
    const items = ((await list.json()) as { items: { id: string; subject: string }[] }).items;
    expect(items).toHaveLength(2);
    expect(items[0]?.subject).toBe('ارجاع پرونده به سرپرست');
    const id = items[0]?.id ?? '';
    expect(
      (await call(colleague.headers, `/notifications/${id}/read`, { method: 'POST' })).status,
    ).toBe(404);
    expect(
      (await call(supervisor.headers, `/notifications/${id}/read`, { method: 'POST' })).status,
    ).toBe(204);
    const unread = await call(supervisor.headers, '/notifications?unread=true');
    expect(((await unread.json()) as { items: unknown[] }).items).toHaveLength(1);
    expect((await call(service, '/notifications')).status).toBe(403);
    expect((await call({ authorization: 'Bearer x' }, '/notifications')).status).toBe(401);
  });

  it('preferences: Bale needs a chat id; turning in-app off stops in-app rows', async () => {
    const put = (items: unknown) =>
      call(colleague.headers, '/me/notification-preferences', {
        method: 'PUT',
        body: JSON.stringify({ items }),
      });
    expect((await put([{ channel: 'bale', enabled: true, address: null }])).status).toBe(400);
    expect((await put([{ channel: 'email', enabled: true, address: '1001' }])).status).toBe(400);
    const saved = await put([
      { channel: 'in_app', enabled: false, address: null },
      { channel: 'bale', enabled: true, address: '2002' },
    ]);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({
      items: [
        { channel: 'in_app', enabled: false, address: null },
        { channel: 'email', enabled: true, address: null },
        { channel: 'bale', enabled: true, address: '2002' },
      ],
    });
    const { eventId } = await escalate();
    const channels = await pool.query<{ channel: string }>(
      'SELECT channel FROM chnl.notification WHERE request_event_id = $1 AND user_id = $2 ORDER BY channel',
      [eventId, colleague.id],
    );
    expect(channels.rows.map((row) => row.channel)).toEqual(['bale', 'email']);
    expect((await call(service, '/me/notification-preferences')).status).toBe(403);
  });
});
