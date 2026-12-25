// @integration — T-614 the broadcast list on a migrated DB with the real permission matrix: people
// see the broadcasts they created and the ones in their approve scope, nothing of another unit;
// sending accounts only for whoever may send; pages follow the cursor; the message and its creator
// are readable by the second person.
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  type TestPerson,
} from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { broadcastRoutes } from './modules/broadcasts/index.ts';
import { segmentContacts } from './modules/marketing/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const people = {} as Record<
  'sender' | 'agent' | 'approver' | 'otherUnit' | 'viewer' | 'admin',
  TestPerson
>;
const accounts = {} as Record<'email' | 'bale' | 'closed' | 'sms', string>;
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let close: () => Promise<void>;

interface Item {
  id: string;
  created_by: string;
  text: string;
  recipients: Record<string, number>;
}
interface Page {
  items: Item[];
  next_cursor: string | null;
  accounts: { id: string; display_name: string; provider: string }[];
}

const insertId = async (sql: string, values: unknown[]) =>
  (await pool.query<{ id: string }>(sql, values)).rows[0]?.id as string;

const unit = (name: string) =>
  insertId('INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id', [
    ...[tenant, name],
  ]);

const account = (provider: string, name: string, more: { status?: string; unit?: string }) =>
  insertId(
    `INSERT INTO chnl.account (tenant_id, provider, alias, display_name, status, business_unit_id)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [tenant, provider, randomUUID(), name, more.status ?? 'active', more.unit ?? null],
  );

/** A broadcast row as creation (and approval) leaves it, `minute` minutes into the day. */
function broadcast(
  who: TestPerson,
  minute: number,
  more: { unit?: string; approver?: TestPerson },
) {
  return insertId(
    `INSERT INTO chnl.broadcast (tenant_id, account_id, business_unit_id, subject, body, contact_ids,
       created_by, created_at, status, approved_by, approved_at)
     VALUES ($1, $2, $3, 'جشنواره', $4, '{1,2,3}', $5, $6, $7, $8, $9) RETURNING id`,
    [
      ...[tenant, accounts.email, more.unit ?? null, `پیام ${minute}`, who.id],
      new Date(Date.UTC(2026, 11, 1, 8, minute)),
      ...(more.approver
        ? ['approved', more.approver.id, new Date(Date.UTC(2026, 11, 1, 9))]
        : ['draft', null, null]),
    ],
  );
}

const units = { a: '', b: '' };

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'bl', 'فهرست')", [tenant]);
  [units.a, units.b] = [await unit('بازاریابی'), await unit('شعبه')];
  accounts.email = await account('email', 'خبرنامه', { unit: units.a });
  accounts.bale = await account('bale', 'بازوی بله', {});
  accounts.closed = await account('email', 'بسته', { status: 'disabled' });
  accounts.sms = await account('sms_http', 'پیامک', {});
  const person = (role: string, extra: object = {}) =>
    createPerson(pool, issuer, { tenantId: tenant, role, ...extra });
  const inUnit = (id: string) => ({
    businessUnitId: id,
    scope: { type: 'business_unit', id } as const,
  });
  // A sales manager sends for their teams (scope M), so one without a team may not send at all.
  const team = await insertId(
    `INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, 'فروش') RETURNING id`,
    [tenant, units.a],
  );
  people.sender = await person('sales_manager', { businessUnitId: units.a, teams: [team] });
  people.agent = await person('sales_agent');
  people.approver = await person('marketing_manager', inUnit(units.a));
  people.otherUnit = await person('marketing_manager', inUnit(units.b));
  people.viewer = await person('viewer');
  people.admin = await person('super_admin');
}

beforeAll(async () => {
  const started = await startMigratedDatabase(4);
  pool = started.pool;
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
    modules: [broadcastRoutes({ pool, audit, segments: segmentContacts })],
  });
  close = async () => {
    await app.close();
    await pool.end();
    await started.database.container.stop();
  };
}, 300_000);

afterAll(async () => {
  await close?.();
});

const get = (who: TestPerson, path = '') =>
  app.inject({ url: `/api/v1/channels/broadcasts${path}`, headers: who.headers });
async function list(who: TestPerson, query = '') {
  const response = await get(who, query);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<Page>();
}
const ids = (page: Page) => page.items.map((item) => item.id);

describe('T-614 broadcast list', () => {
  it('shows own drafts and the approve scope, newest first; another unit and no permission see none', async () => {
    const byAgent = await broadcast(people.agent, 1, { unit: units.a });
    const bySender = await broadcast(people.sender, 2, { unit: units.a });
    const otherUnit = await broadcast(people.sender, 3, { unit: units.b });
    const approved = await broadcast(people.sender, 4, {
      unit: units.a,
      approver: people.approver,
    });
    await pool.query(
      `INSERT INTO chnl.broadcast_recipient (tenant_id, broadcast_id, crm_contact_id, status, reason)
       VALUES ($1, $2, '1', 'requested', NULL), ($1, $2, '2', 'requested', NULL),
              ($1, $2, '3', 'suppressed', 'no_consent')`,
      [tenant, approved],
    );

    expect(ids(await list(people.agent))).toEqual([byAgent]);
    expect(ids(await list(people.sender))).toEqual([approved, otherUnit, bySender]);
    expect(ids(await list(people.approver))).toEqual([approved, bySender, byAgent]);
    expect(ids(await list(people.otherUnit))).toEqual([otherUnit]);
    expect(ids(await list(people.admin))).toEqual([approved, otherUnit, bySender, byAgent]);
    expect(ids(await list(people.approver, '?status=draft'))).toEqual([bySender, byAgent]);

    expect((await get(people.viewer)).statusCode).toBe(403);
    const denied = await pool.query(
      `SELECT 1 FROM logs.audit_event WHERE action = 'channels.message.send'
          AND outcome = 'denied' AND actor_id = $1`,
      [people.viewer.id],
    );
    expect(denied.rowCount).toBe(1);

    // The second person reads the message, who wrote it and what became of it.
    expect((await list(people.approver)).items[0]).toMatchObject({
      ...{ subject: 'جشنواره', text: 'پیام 4', created_by: people.sender.id, contact_count: 3 },
      ...{ created_at: '2026-12-01T08:04:00.000Z', approved_at: '2026-12-01T09:00:00.000Z' },
      recipients: { requested: 2, no_consent: 1 },
    });
    const single = (await get(people.approver, `/${bySender}`)).json<Item>();
    expect(single).toMatchObject({ text: 'پیام 2', recipients: {}, approved_at: null });
    expect((await list(people.approver, '?status=draft')).items[0]).toEqual(single);
  });

  it('names the usable accounts only to people who may send', async () => {
    const usable = [
      { id: accounts.bale, display_name: 'بازوی بله', provider: 'bale' },
      { id: accounts.email, display_name: 'خبرنامه', provider: 'email' },
    ];
    expect((await list(people.agent)).accounts).toEqual(usable);
    expect((await list(people.approver)).accounts).toEqual([]);
  });

  it('pages with the cursor without losing or repeating rows of one instant; a bad cursor is 400', async () => {
    for (let index = 0; index < 5; index += 1) await broadcast(people.admin, 30, { unit: units.b });
    const all = ids(await list(people.admin));
    const seen: string[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const page: Page = await list(people.admin, `?limit=2${cursor && `&cursor=${cursor}`}`);
      expect(page.items.length).toBeLessThanOrEqual(2);
      seen.push(...ids(page));
      cursor = page.next_cursor;
    }
    expect(seen).toEqual(all);
    expect((await get(people.admin, '?cursor=nope')).statusCode).toBe(400);
  });
});
