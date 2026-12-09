// Segment integration test setup (T-322): a tenant with two business units, an email account in
// unit A, people (super_admin, unit-A marketing manager and analyst, unit-B marketing manager) and
// six CRM contacts whose consent states cover every audience outcome.
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { handleOnce, type EventEnvelope } from '@lavin/events';
import { createPerson, createTestIssuer, type TestPerson } from '@lavin/test-kit';
import type pg from 'pg';
import { buildApp } from '../app.ts';
import { createTokenVerifier } from '../auth.ts';
import { createAuditStore } from '../modules/audit/index.ts';
import { broadcastFanout, broadcastRoutes } from '../modules/broadcasts/index.ts';
import { recordConsent } from '../modules/consent/index.ts';
import { marketingRoutes, segmentContacts } from '../modules/marketing/index.ts';
import { startMigratedDatabase } from './database.ts';

export type Role = 'admin' | 'manager' | 'analyst' | 'otherUnit';
export type ContactKey = 'granted' | 'optedOut' | 'none' | 'capped' | 'second' | 'otherUnit';

export interface SegmentStack {
  pool: pg.Pool;
  app: Awaited<ReturnType<typeof buildApp>>;
  tenant: string;
  ids: { unitA: string; unitB: string; teamA: string; teamB: string; account: string };
  people: Record<Role, TestPerson>;
  contacts: Record<ContactKey, string>;
  /** Runs the broadcast fan-out of an approved broadcast once. */
  fanOut: (broadcastId: string) => Promise<boolean>;
  close: () => Promise<void>;
}

const insertId = async (pool: pg.Pool, sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function seedOrg(pool: pg.Pool, tenant: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'sg', 'سگمنت')", [tenant]);
  const unitSql = 'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id';
  const teamSql =
    'INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id';
  const unitA = await insertId(pool, unitSql, [tenant, 'بازاریابی']);
  const unitB = await insertId(pool, unitSql, [tenant, 'شعبه']);
  const teamA = await insertId(pool, teamSql, [tenant, unitA, 'فروش الف']);
  const teamB = await insertId(pool, teamSql, [tenant, unitB, 'فروش ب']);
  const account = await insertId(
    pool,
    `INSERT INTO chnl.account (tenant_id, provider, alias, display_name, status, business_unit_id)
     VALUES ($1, 'email', $2, 'خبرنامه', 'active', $3) RETURNING id`,
    [tenant, randomUUID(), unitA],
  );
  return { unitA, unitB, teamA, teamB, account };
}

async function seedPeople(pool: pg.Pool, tenant: string, ids: SegmentStack['ids']) {
  const issuer = await createTestIssuer();
  const unitPerson = (role: string, unitId: string) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      businessUnitId: unitId,
      scope: { type: 'business_unit', id: unitId },
    });
  const people: Record<Role, TestPerson> = {
    admin: await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' }),
    manager: await unitPerson('marketing_manager', ids.unitA),
    analyst: await unitPerson('analyst', ids.unitA),
    otherUnit: await unitPerson('marketing_manager', ids.unitB),
  };
  return { issuer, people };
}

async function seedContacts(stack: Pick<SegmentStack, 'pool' | 'tenant' | 'ids' | 'people'>) {
  const { pool, tenant, ids } = stack;
  const keys: ContactKey[] = ['granted', 'optedOut', 'none', 'capped', 'second', 'otherUnit'];
  const contacts = {} as Record<ContactKey, string>;
  for (const [index, key] of keys.entries()) {
    const id = String(7001 + index);
    const team = key === 'otherUnit' ? ids.teamB : ids.teamA;
    const fields = {
      title: `مخاطب ${key}`,
      email: `${key}@seg.example`,
      phone: `+98912000000${index}`,
    };
    await pool.query(
      `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, team_id, fields, changed_at)
       VALUES ($1, 'contact', $2, 1, $3, $4, now())`,
      [tenant, id, team, fields],
    );
    contacts[key] = id;
    const consent = { tenantId: tenant, purpose: 'marketing', channel: 'email' } as const;
    const evidence = { form: 'newsletter' };
    const entry = { ...consent, evidence, crmContactId: id, address: fields.email };
    if (key !== 'none') await recordConsent(pool, { ...entry, granted: true });
    if (key === 'optedOut') await recordConsent(pool, { ...entry, granted: false });
  }
  await earlierSends(stack, contacts.capped);
  return contacts;
}

/** `capped` already got the default maximum (2 in 7 days) from two earlier broadcasts. */
async function earlierSends(
  stack: Pick<SegmentStack, 'pool' | 'tenant' | 'ids' | 'people'>,
  contactId: string,
) {
  const { pool, tenant, people } = stack;
  for (let send = 0; send < 2; send++) {
    const earlier = await insertId(
      pool,
      `INSERT INTO chnl.broadcast (tenant_id, account_id, subject, body, contact_ids, created_by,
         status, approved_by) VALUES ($1, $2, 'قبلی', 'قبلی', $3, $4, 'approved', $5) RETURNING id`,
      [tenant, stack.ids.account, [contactId], people.admin.id, people.manager.id],
    );
    await pool.query(
      `INSERT INTO chnl.broadcast_recipient (tenant_id, broadcast_id, crm_contact_id, status)
       VALUES ($1, $2, $3, 'requested')`,
      [tenant, earlier, contactId],
    );
  }
}

async function approvedEvent(pool: pg.Pool, id: string): Promise<EventEnvelope> {
  const { rows } = await pool.query<Record<string, unknown>>(
    `SELECT * FROM evnt.outbox WHERE event_type = 'broadcast.approved.v1' AND aggregate_id = $1`,
    [id],
  );
  const row = rows[0] ?? {};
  const occurredAt = (row['occurred_at'] as Date).toISOString();
  return { ...row, event_id: row['id'], occurred_at: occurredAt } as unknown as EventEnvelope;
}

export async function startSegmentStack(): Promise<SegmentStack> {
  const started = await startMigratedDatabase(6);
  const { pool } = started;
  const tenant = randomUUID();
  const ids = await seedOrg(pool, tenant);
  const { issuer, people } = await seedPeople(pool, tenant, ids);
  const contacts = await seedContacts({ pool, tenant, ids, people });
  const audit = createAuditStore(pool);
  const app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [
      marketingRoutes({ pool, audit, webUrl: 'http://localhost:3000' }),
      broadcastRoutes({ pool, audit, segments: segmentContacts }),
    ],
  });
  const fanOut = async (broadcastId: string) =>
    handleOnce(
      { pool, consumer: 'broadcast-fanout', handler: broadcastFanout() },
      await approvedEvent(pool, broadcastId),
    );
  const close = async () => {
    await app.close();
    await pool.end();
    await started.database.container.stop();
  };
  return { pool, app, tenant, ids, people, contacts, fanOut, close };
}
