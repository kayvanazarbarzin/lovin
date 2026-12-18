// @integration — T-211 broadcast on a migrated DB with the real permission matrix. A draft sends
// nothing; the creator cannot approve their own broadcast; an approver of another business unit
// gets 404, a user without `channels.broadcast.approve` 403. After approval the fan-out requests one
// send per opted-in contact; opted-out, never-consented and capped contacts are `suppressed` with
// their reason. A worker that dies mid fan-out and the redelivery afterwards send nobody twice.
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { handleOnce, type EventEnvelope, type EventHandler } from '@lavin/events';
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
import { broadcastFanout, broadcastRoutes } from './modules/broadcasts/index.ts';
import { recordConsent } from './modules/consent/index.ts';
import { segmentContacts } from './modules/marketing/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const tenant = randomUUID();
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let close: () => Promise<void>;
let account: string;
const people: Record<'creator' | 'approver' | 'otherUnit' | 'agent' | 'admin', TestPerson> =
  {} as never;
let otherTeamContact: string;
let contactSeq = 1000;

async function insertRow<T>(sql: string, values: unknown[]) {
  const { rows } = await pool.query<{ id: T }>(sql, values);
  return rows[0]?.id as T;
}

/** A CRM contact in the projection, visible to the team (and to its owner, when given). */
async function contact(team: string, email: string, owner: string | null = null) {
  const id = String(++contactSeq);
  await pool.query(
    `INSERT INTO sale.crm_record
       (tenant_id, entity, record_id, revision, team_id, owner_user_id, fields, changed_at)
     VALUES ($1, 'contact', $2, 1, $3, $4, $5, now())`,
    [tenant, id, team, owner, { title: 'مخاطب', email }],
  );
  return id;
}

const marketing = (contactId: string | null, address: string, granted: boolean) =>
  recordConsent(pool, {
    tenantId: tenant,
    purpose: 'marketing',
    channel: 'email',
    granted,
    evidence: { form: 'newsletter' },
    crmContactId: contactId,
    address,
  });

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'bc', 'انبوه')", [tenant]);
  const unit = (name: string) =>
    insertRow<string>(
      'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id',
      [tenant, name],
    );
  const [unitA, unitB] = [await unit('بازاریابی'), await unit('شعبه')];
  const team = (bu: string, name: string) =>
    insertRow<string>(
      'INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id',
      [tenant, bu, name],
    );
  const [teamA, teamB] = [await team(unitA, 'فروش'), await team(unitB, 'فروش')];
  account = await insertRow<string>(
    `INSERT INTO chnl.account (tenant_id, provider, alias, display_name, status, business_unit_id)
     VALUES ($1, 'email', $2, 'خبرنامه', 'active', $3) RETURNING id`,
    [tenant, randomUUID(), unitA],
  );
  const person = (role: string, extra: object) =>
    createPerson(pool, issuer, { tenantId: tenant, role, ...extra });
  people.creator = await person('sales_manager', { teams: [teamA], businessUnitId: unitA });
  people.approver = await person('marketing_manager', {
    businessUnitId: unitA,
    scope: { type: 'business_unit', id: unitA },
  });
  people.otherUnit = await person('marketing_manager', {
    businessUnitId: unitB,
    scope: { type: 'business_unit', id: unitB },
  });
  people.agent = await person('sales_agent', { teams: [teamA] });
  people.admin = await person('super_admin', {});
  otherTeamContact = await contact(teamB, 'b@example.ir');
  return teamA;
}

let teamA: string;

beforeAll(async () => {
  const started = await startMigratedDatabase(6);
  pool = started.pool;
  const issuer = await createTestIssuer();
  teamA = await seed(issuer);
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

const call = (who: TestPerson, path: string, payload?: object) =>
  app.inject({
    method: payload ? 'POST' : 'GET',
    url: `/api/v1/channels/broadcasts${path}`,
    headers: who.headers,
    ...(payload ? { payload } : {}),
  });

const draft = (who: TestPerson, contactIds: string[]) =>
  call(who, '', { account_id: account, contact_ids: contactIds, subject: 'تخفیف', text: 'سلام' });

const approveAs = (who: TestPerson, id: string) =>
  app.inject({
    method: 'POST',
    url: `/api/v1/channels/broadcasts/${id}/approve`,
    headers: who.headers,
  });

async function approvedEvent(id: string): Promise<EventEnvelope> {
  const { rows } = await pool.query<Record<string, unknown>>(
    `SELECT * FROM evnt.outbox WHERE event_type = 'broadcast.approved.v1' AND aggregate_id = $1`,
    [id],
  );
  const row = rows[0] ?? {};
  return {
    ...row,
    event_id: row['id'],
    occurred_at: (row['occurred_at'] as Date).toISOString(),
  } as unknown as EventEnvelope;
}

async function sendRequests(broadcastId: string) {
  const { rows } = await pool.query<{ to: string; client_msg_id: string }>(
    `SELECT o.payload->>'to' AS to, o.payload->>'client_msg_id' AS client_msg_id
       FROM evnt.outbox o JOIN chnl.broadcast_recipient r ON r.id = o.aggregate_id
      WHERE o.event_type = 'message.send.requested.v1' AND r.broadcast_id = $1 ORDER BY 1`,
    [broadcastId],
  );
  return rows;
}

async function recipients(broadcastId: string) {
  const { rows } = await pool.query<{ crm_contact_id: string; status: string; reason: string }>(
    `SELECT crm_contact_id, status, reason FROM chnl.broadcast_recipient
      WHERE broadcast_id = $1 ORDER BY crm_contact_id`,
    [broadcastId],
  );
  return rows;
}

/** A send to the contact from an earlier, already fanned-out broadcast. */
async function earlierSend(contactId: string) {
  const id = await insertRow<string>(
    `INSERT INTO chnl.broadcast (tenant_id, account_id, subject, body, contact_ids, created_by,
       status, approved_by) VALUES ($1, $2, 'قبلی', 'قبلی', $3, $4, 'approved', $5) RETURNING id`,
    [tenant, account, [contactId], people.creator.id, people.approver.id],
  );
  await pool.query(
    `INSERT INTO chnl.broadcast_recipient (tenant_id, broadcast_id, crm_contact_id, status)
     VALUES ($1, $2, $3, 'requested')`,
    [tenant, id, contactId],
  );
}

const deliver = (handler: EventHandler, event: EventEnvelope, consumer = 'broadcast-fanout') =>
  handleOnce({ pool, consumer, handler }, event);

/** A fan-out whose process dies after `sends` send requests: its transaction never commits. */
function dyingFanout(sends: number): EventHandler {
  return async (event, tx) => {
    let left = sends;
    const query = tx.query.bind(tx) as (text: string, values?: unknown[]) => Promise<unknown>;
    const proxy = new Proxy(tx, {
      get: (target, property) =>
        property === 'query'
          ? async (text: string, values?: unknown[]) => {
              if (/INSERT INTO evnt\.outbox/.test(text) && left-- === 0)
                throw new Error('worker killed');
              return query(text, values);
            }
          : Reflect.get(target, property),
    });
    await broadcastFanout()(event, proxy);
  };
}

describe('broadcast', () => {
  it('needs a second approver; drafts send nothing; scope and permission are enforced', async () => {
    const id1 = await contact(teamA, 'one@example.ir');
    const created = await draft(people.creator, [id1]);
    expect(created.statusCode).toBe(201);
    const id = created.json<{ id: string }>().id;
    expect(created.json()).toMatchObject({ status: 'draft', contact_count: 1, recipients: {} });
    expect(
      await pool.query(`SELECT 1 FROM evnt.outbox WHERE aggregate_id = $1`, [id]),
    ).toMatchObject({ rowCount: 0 });

    // A contact the creator cannot see is refused as if it did not exist.
    expect((await draft(people.creator, [id1, otherTeamContact])).json()).toMatchObject({
      status: 422,
      code: 'CONTACT_NOT_FOUND',
    });

    expect((await approveAs(people.agent, id)).statusCode).toBe(403);
    expect((await approveAs(people.otherUnit, id)).statusCode).toBe(404);
    expect((await call(people.otherUnit, `/${id}`)).statusCode).toBe(404);

    // super_admin holds both permissions, yet cannot approve the broadcast they created.
    const own = (await draft(people.admin, [id1])).json<{ id: string }>().id;
    const self = await approveAs(people.admin, own);
    expect(self.statusCode).toBe(403);
    expect(self.json()).toMatchObject({ code: 'SELF_APPROVAL' });
    const denied = await pool.query(
      `SELECT 1 FROM logs.audit_event WHERE action = 'channels.broadcast.approve'
          AND outcome = 'denied' AND entity_id = $1`,
      [own],
    );
    expect(denied.rowCount).toBe(1);
    expect((await approveAs(people.approver, id)).json()).toMatchObject({ status: 'approved' });
    expect((await approveAs(people.approver, id)).json()).toMatchObject({
      code: 'BROADCAST_NOT_DRAFT',
    });
    expect(
      await pool.query(`SELECT 1 FROM evnt.outbox WHERE aggregate_id = $1`, [own]),
    ).toMatchObject({ rowCount: 0 });
  });

  it('suppresses opted-out, unconsented and capped contacts; a dying worker sends nobody twice', async () => {
    const granted = await contact(teamA, 'g@example.ir');
    const optedOut = await contact(teamA, 'o@example.ir');
    const unsubscribed = await contact(teamA, 'u@example.ir');
    const none = await contact(teamA, 'n@example.ir');
    const capped = await contact(teamA, 'c@example.ir');
    const second = await contact(teamA, 's@example.ir');
    for (const [id, address] of [
      [granted, 'g@example.ir'],
      [optedOut, 'o@example.ir'],
      [unsubscribed, 'u@example.ir'],
      [capped, 'c@example.ir'],
      [second, 's@example.ir'],
    ] as const)
      await marketing(id, address, true);
    await marketing(optedOut, 'o@example.ir', false);
    // The unsubscribe link records the address only, without the contact.
    await marketing(null, 'u@example.ir', false);
    // `capped` already got the default maximum (2 in 7 days) from earlier broadcasts.
    await earlierSend(capped);
    await earlierSend(capped);

    const audience = [granted, optedOut, unsubscribed, none, capped, second];
    const id = (await draft(people.creator, audience)).json<{ id: string }>().id;
    expect((await approveAs(people.approver, id)).statusCode).toBe(200);
    const event = await approvedEvent(id);

    // The worker dies after the first send request: nothing of the fan-out is kept.
    await expect(deliver(dyingFanout(1), event)).rejects.toThrow('worker killed');
    expect(await recipients(id)).toEqual([]);
    expect(await sendRequests(id)).toEqual([]);

    expect(await deliver(broadcastFanout(), event)).toBe(true);
    expect(await deliver(broadcastFanout(), event)).toBe(false);
    // Even a replay that bypasses the inbox (new consumer name) adds no second request.
    expect(await deliver(broadcastFanout(), event, 'broadcast-fanout-replay')).toBe(true);

    const sends = await sendRequests(id);
    expect(sends.map((send) => send.to)).toEqual(['g@example.ir', 's@example.ir']);
    expect(new Set(sends.map((send) => send.client_msg_id)).size).toBe(2);
    const outcome = Object.fromEntries(
      (await recipients(id)).map((row) => [row.crm_contact_id, row.reason ?? row.status]),
    );
    expect(outcome).toEqual({
      [granted]: 'requested',
      [optedOut]: 'opted_out',
      [unsubscribed]: 'opted_out',
      [none]: 'no_consent',
      [capped]: 'frequency_cap',
      [second]: 'requested',
    });
    expect((await call(people.creator, `/${id}`)).json()).toMatchObject({
      recipients: { requested: 2, opted_out: 2, no_consent: 1, frequency_cap: 1 },
    });
  });

  it('T-566 lets a sales agent address their own contact, not a teammate’s', async () => {
    const own = await contact(teamA, 'own@example.ir', people.agent.id);
    const teammate = await contact(teamA, 'mate@example.ir', people.creator.id);
    expect((await draft(people.agent, [own])).statusCode).toBe(201);
    expect((await draft(people.agent, [teammate])).json()).toMatchObject({
      status: 422,
      code: 'CONTACT_NOT_FOUND',
    });
  });
});
