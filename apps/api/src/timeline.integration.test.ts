// @integration — T-107: account/contact CRUD on Corteza and the scoped Timeline 360 projection, with
// the calls asked for from the contact page and how they went (T-609).
import { randomUUID } from 'node:crypto';
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, describe, expect, it } from 'vitest';
import { startCrmApi, type Json } from './test-support/crm.ts';
import { AGENT, customer, dialedCalls } from './test-support/dialed-calls.ts';

disableRyukOnWindows();
const api = await startCrmApi();
const { call, people, pool, teamA, teamB, tenant } = api;
afterAll(() => api.stop(), 120_000);

let contact: Json;
let otherContact: Json;
let account: Json;
let otherAccount: Json;

describe('T-107 accounts and contacts', () => {
  it('creates, reads, lists and edits records through the scoped adapter', async () => {
    const createdAccount = await call(people.managerA, 'POST /accounts', {
      name: 'شركت لاوين',
      industry: 'نرم‌افزار',
    });
    expect(createdAccount.status).toBe(201);
    expect(createdAccount.body).toMatchObject({ name: 'شرکت لاوین', team_id: teamA });
    account = createdAccount.body;
    expect((await call(people.managerA, `GET /accounts/${String(account['id'])}`)).status).toBe(
      200,
    );
    const editedAccount = await call(
      people.managerA,
      `PATCH /accounts/${String(account['id'])}`,
      { industry: 'فناوری' },
      { 'if-match': createdAccount.etag },
    );
    expect(editedAccount.body['industry']).toBe('فناوری');

    const created = await call(people.managerA, 'POST /contacts', {
      name: 'علي رضايي',
      phone: '۰۹۱۲ ۱۲۳ ۴۵۶۷',
      email: 'PERSON@EXAMPLE.COM',
      account_id: account['id'],
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      name: 'علی رضایی',
      phone: '+989121234567',
      email: 'person@example.com',
      account_id: account['id'],
      team_id: teamA,
    });
    contact = created.body;

    const patched = await call(
      people.managerA,
      `PATCH /contacts/${String(contact['id'])}`,
      { name: 'علی رضایی دوم' },
      { 'if-match': created.etag },
    );
    expect(patched.status).toBe(200);
    expect(patched.body['name']).toBe('علی رضایی دوم');
    expect((await call(people.managerA, 'GET /contacts')).body['items']).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: contact['id'] })]),
    );
    expect((await call(people.outsider, 'POST /contacts', { name: 'ممنوع' })).status).toBe(403);
    expect((await call(people.outsider, 'POST /accounts', { name: 'ممنوع' })).status).toBe(403);
    const events = await pool.query<{ event_type: string }>(
      `SELECT event_type FROM evnt.outbox
        WHERE tenant_id = $1 AND event_type IN ('account.created.v1', 'contact.created.v1')`,
      [tenant],
    );
    expect(events.rows.map((row) => row.event_type).sort()).toEqual([
      'account.created.v1',
      'contact.created.v1',
    ]);
  });

  it('returns 404 for a cross-team contact and 403 without the endpoint permission', async () => {
    otherAccount = (await call(people.managerB, 'POST /accounts', { name: 'حساب تیم ب' })).body;
    otherContact = (
      await call(people.managerB, 'POST /contacts', {
        name: 'تیم ب',
        account_id: otherAccount['id'],
      })
    ).body;
    expect(
      (await call(people.managerA, `GET /contacts/${String(otherContact['id'])}`)).status,
    ).toBe(404);
    expect(
      (await call(people.managerA, `GET /accounts/${String(otherAccount['id'])}`)).status,
    ).toBe(404);
    const contacts = (await call(people.managerA, 'GET /contacts')).body['items'] as Json[];
    const accounts = (await call(people.managerA, 'GET /accounts')).body['items'] as Json[];
    expect(contacts.map((item) => item['id'])).not.toContain(otherContact['id']);
    expect(accounts.map((item) => item['id'])).not.toContain(otherAccount['id']);
    expect(
      (
        await call(
          people.managerA,
          `PATCH /contacts/${String(otherContact['id'])}`,
          { name: 'نشت' },
          { 'if-match': `"${String(otherContact['version'])}"` },
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await call(
          people.managerA,
          `PATCH /accounts/${String(otherAccount['id'])}`,
          { industry: 'نشت' },
          { 'if-match': `"${String(otherAccount['version'])}"` },
        )
      ).status,
    ).toBe(404);
    expect((await call(people.outsider, `GET /contacts/${String(contact['id'])}`)).status).toBe(
      403,
    );
    expect((await call(people.outsider, `GET /accounts/${String(account['id'])}`)).status).toBe(
      403,
    );
    expect((await call(people.outsider, 'GET /contacts')).status).toBe(403);
    expect((await call(people.outsider, 'GET /accounts')).status).toBe(403);
  });

  it('T-539: filters by account and owner inside the scope', async () => {
    const ids = async (path: string) =>
      ((await call(people.managerA, `GET ${path}`)).body['items'] as Json[]).map(
        (item) => item['id'],
      );
    expect(await ids(`/contacts?account_id=${String(account['id'])}`)).toEqual([contact['id']]);
    expect(await ids(`/contacts?account_id=${String(otherAccount['id'])}`)).toEqual([]);
    expect(await ids(`/accounts?owner_id=${people.managerA.id}`)).toContain(account['id']);
    expect(await ids(`/accounts?owner_id=${people.managerB.id}`)).toEqual([]);
    const refused = await call(
      people.managerA,
      `GET /accounts?account_id=${String(account['id'])}`,
    );
    expect(refused.status).toBe(400);
  });
});

async function seedTimeline() {
  const contactRef = String(contact['crm_ref']);
  const identity = await pool.query<{ id: string }>(
    `INSERT INTO cust.identity
       (tenant_id, crm_contact_id, identity_type, identity_value, confidence, verification, linked_by)
     VALUES ($1, $2, 'email', 'person@example.com', 1, 'agent_confirmed', 'test') RETURNING id`,
    [tenant, contactRef],
  );
  const identityId = identity.rows[0]?.id as string;
  const connection = await pool.query<{ id: string }>(
    `INSERT INTO call.pbx_connection (tenant_id, name, host, port)
     VALUES ($1, 'Timeline PBX', 'pbx.internal', 5039) RETURNING id`,
    [tenant],
  );
  await pool.query(
    `INSERT INTO call.call
       (tenant_id, connection_id, linkedid, direction, agent_user_id, started_at, identity_id)
     VALUES ($1, $2, 'call-a', 'inbound', $3, '2026-01-05T11:00:00Z', $5),
            ($1, $2, 'call-b', 'outbound', $4, '2026-01-05T11:01:00Z', $5)`,
    [tenant, connection.rows[0]?.id, people.managerA.id, people.managerB.id, identityId],
  );
  const accountId = randomUUID();
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name)
     VALUES ($1, $2, 'email', $3, 'Test')`,
    [accountId, tenant, randomUUID()],
  );
  for (const [team, suffix, at] of [
    [teamA, 'a', '2026-01-05T10:00:00Z'],
    [teamB, 'b', '2026-01-05T10:01:00Z'],
  ] as const) {
    const conversationId = randomUUID();
    await pool.query(
      `INSERT INTO chnl.conversation
         (id, tenant_id, account_id, external_chat_id, identity_id, assignee_id, team_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [conversationId, tenant, accountId, `chat-${suffix}`, identityId, people.managerA.id, team],
    );
    await pool.query(
      `INSERT INTO chnl.message
         (tenant_id, conversation_id, account_id, direction, author_type, created_at)
       VALUES ($1, $2, $3, 'in', 'contact', $4)`,
      [tenant, conversationId, accountId, at],
    );
  }

  await pool.query(
    `INSERT INTO care.ticket (tenant_id, crm_contact_id, title, source, team_id, created_at)
     VALUES ($1, $2, 'پرونده الف', 'manual', $3, '2026-01-05T09:00:00Z'),
            ($1, $2, 'پرونده ب', 'manual', $4, '2026-01-05T09:01:00Z')`,
    [tenant, contactRef, teamA, teamB],
  );
  await pool.query(
    `INSERT INTO sale.crm_record
       (tenant_id, entity, record_id, revision, team_id, owner_user_id, fields, changed_at)
     VALUES ($1, 'deal', 'deal-a', 1, $2, $4, $5, '2026-01-05T08:00:00Z'),
            ($1, 'deal', 'deal-b', 1, $3, $4, $6, '2026-01-05T08:01:00Z')`,
    [
      tenant,
      teamA,
      teamB,
      people.managerA.id,
      { title: 'معامله الف', contact_id: contactRef },
      { title: 'معامله ب', contact_id: contactRef },
    ],
  );
  const board = await pool.query<{ id: string }>(
    `INSERT INTO task.board (tenant_id, key, name, owner_team)
     VALUES ($1, $2, 'Timeline', $3) RETURNING id`,
    [tenant, randomUUID(), teamA],
  );
  const column = await pool.query<{ id: string }>(
    `INSERT INTO task.board_column (board_id, key, name, position)
     VALUES ($1, 'todo', 'Todo', 1) RETURNING id`,
    [board.rows[0]?.id],
  );
  await pool.query(
    `INSERT INTO task.task
       (tenant_id, board_id, column_id, kind, title, team_id, related_type, related_id, created_at)
     VALUES ($1, $2, $3, 'standalone', 'تسک الف', $4, 'contact', $6, '2026-01-05T07:00:00Z'),
            ($1, $2, $3, 'standalone', 'تسک ب', $5, 'contact', $6, '2026-01-05T07:01:00Z')`,
    [tenant, board.rows[0]?.id, column.rows[0]?.id, teamA, teamB, contact['id']],
  );
}

describe('T-107 Timeline 360', () => {
  it('returns at least three sources in descending time order and removes cross-team items', async () => {
    await seedTimeline();
    const response = await call(
      people.managerA,
      `GET /contacts/${String(contact['id'])}/timeline?limit=20`,
    );
    expect(response.status).toBe(200);
    const items = response.body['items'] as Json[];
    expect(new Set(items.map((item) => item['type'])).size).toBeGreaterThanOrEqual(3);
    expect(items.map((item) => item['at'])).toEqual(
      [...items.map((item) => String(item['at']))].sort().reverse(),
    );
    expect(items.map((item) => item['summary'])).toEqual(
      expect.arrayContaining(['inbound', 'in', 'پرونده الف', 'معامله الف', 'تسک الف']),
    );
    expect(items.map((item) => item['summary'])).not.toEqual(
      expect.arrayContaining(['outbound', 'پرونده ب', 'معامله ب', 'تسک ب']),
    );
  });

  it('supports type filters and cursor pagination; cross-team contact is 404', async () => {
    const first = await call(
      people.managerA,
      `GET /contacts/${String(contact['id'])}/timeline?types=case,task&limit=1`,
    );
    expect(first.body['items']).toHaveLength(1);
    expect(first.body['next_cursor']).toEqual(expect.any(String));
    const next = encodeURIComponent(String(first.body['next_cursor']));
    const second = await call(
      people.managerA,
      `GET /contacts/${String(contact['id'])}/timeline?types=case,task&limit=1&cursor=${next}`,
    );
    expect((second.body['items'] as Json[])[0]?.['id']).not.toBe(
      (first.body['items'] as Json[])[0]?.['id'],
    );
    expect(
      (await call(people.managerA, `GET /contacts/${String(otherContact['id'])}/timeline`)).status,
    ).toBe(404);
  });

  it('T-609: adds the calls dialed from the contact page within the dial scope', async () => {
    const { dial, record } = await dialedCalls(pool, tenant);
    const from = (by: string, id: unknown, requestedAt: string, status = 'sent') =>
      dial({ by, related: ['contact', String(id)], status, requestedAt });
    const talk = await from(people.agentA.id, contact['id'], '2026-01-06T09:00:00Z');
    const failed = await from(people.managerA.id, contact['id'], '2026-01-06T10:00:00Z', 'failed');
    await from(people.managerB.id, contact['id'], '2026-01-06T11:00:00Z');
    await from(people.managerA.id, otherContact['id'], '2026-01-06T12:00:00Z');
    await record(talk, [AGENT, customer('answered', 3, 18)]);

    const path = `GET /contacts/${String(contact['id'])}/timeline`;
    const calls = await call(people.managerA, `${path}?types=call`);
    const [first, second, recorded, ...others] = calls.body['items'] as Json[];
    expect(first).toEqual({
      type: 'call',
      id: failed,
      at: '2026-01-06T10:00:00.000Z',
      state: 'failed',
    });
    expect(second).toEqual({
      type: 'call',
      id: talk,
      at: '2026-01-06T09:00:00.000Z',
      state: 'sent',
      outcome: 'answered',
      duration_seconds: 42,
    });
    expect(recorded).toMatchObject({ type: 'call', summary: 'inbound' });
    expect(others).toEqual([]);
    const tasks = await call(people.managerA, `${path}?types=task`);
    expect((tasks.body['items'] as Json[]).map((item) => item['type'])).toEqual(['task']);

    const page = await call(people.managerA, `${path}?types=call&limit=1`);
    const next = encodeURIComponent(String(page.body['next_cursor']));
    const older = await call(people.managerA, `${path}?types=call&limit=1&cursor=${next}`);
    expect((older.body['items'] as Json[])[0]?.['id']).toBe(talk);
  });
});
