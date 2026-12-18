// Test support (T-560): a migrated database with two tenants for the voice bot's data tools. Tenant
// a: the caller (by number) and another customer, each with cases, and the missed-call board; tenant
// b: the same number names b's own contact, whose id also names a case in tenant a. Both tenants have
// the bot role from the org install; a person and another service of tenant a hold no bot client.
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { createEvent, writeOutbox, type EventEnvelope } from '@lavin/events';
import { isFeatureEnabled } from '@lavin/settings';
import { createPerson, createTestIssuer, type TestIssuer } from '@lavin/test-kit';
import type pg from 'pg';
import { buildApp } from '../app.ts';
import { createTokenVerifier } from '../auth.ts';
import { transaction } from '../db.ts';
import { createAuditStore } from '../modules/audit/index.ts';
import { callFollowUp, ctiRoutes, grantVoiceBot } from '../modules/cti/index.ts';
import { supportRoutes } from '../modules/support/index.ts';
import { startMigratedDatabase } from './database.ts';

export const CALLER = '+989121234567';
export const STRANGER = '+989350000000';
export const CONTACTS = { caller: 'crm-caller', other: 'crm-other' };
export type Who = 'botA' | 'botB' | 'worker' | 'person';
type Key = 'a' | 'b';

const insertRow = async (pool: pg.Pool, sql: string, values: unknown[]) =>
  (await pool.query<{ id: string }>(`${sql} RETURNING id`, values)).rows[0]?.id as string;

async function seedTenant(pool: pg.Pool, tenant: string, connection: string) {
  await pool.query('INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, $2, $2)', [
    tenant,
    `bot-${tenant}`,
  ]);
  await pool.query(
    `INSERT INTO call.pbx_connection (id, tenant_id, name, host, port, tls, inbound_contexts)
     VALUES ($1, $2, 'PBX', 'pbx', 5038, false, '{from-trunk}')`,
    [connection, tenant],
  );
  await transaction(pool, (tx) => grantVoiceBot(tx, tenant));
}

async function seedData(pool: pg.Pool, tenants: Record<Key, string>) {
  const identity = `INSERT INTO cust.identity (tenant_id, crm_contact_id, identity_type,
    identity_value, confidence, verification, linked_by)
    VALUES ($1, $2, 'phone', $3, 1, 'agent_confirmed', 'test')`;
  await pool.query(identity, [tenants.a, CONTACTS.caller, CALLER]);
  await pool.query(identity, [tenants.b, CONTACTS.other, CALLER]);
  const ticket = (contact: string, status: string, ageMinutes: number) =>
    insertRow(
      pool,
      `INSERT INTO care.ticket (tenant_id, title, source, crm_contact_id, status, created_at)
       VALUES ($1, 'پرونده', 'phone', $2, $3, now() - make_interval(mins => $4))`,
      [tenants.a, contact, status, ageMinutes],
    );
  const cases = {
    open: await ticket(CONTACTS.caller, 'investigating', 60),
    newer: await ticket(CONTACTS.caller, 'new', 5),
    closed: await ticket(CONTACTS.caller, 'closed', 1),
    others: await ticket(CONTACTS.other, 'new', 2),
  };
  const board = await insertRow(
    pool,
    "INSERT INTO task.board (tenant_id, key, name) VALUES ($1, 'callcenter', 'مرکز تماس')",
    [tenants.a],
  );
  await pool.query(
    "INSERT INTO task.board_column (board_id, key, name, position) VALUES ($1, 'todo', 'انجام', 1)",
    [board],
  );
  return cases;
}

async function seedHeaders(pool: pg.Pool, issuer: TestIssuer, tenants: Record<Key, string>) {
  const person = await createPerson(pool, issuer, {
    tenantId: tenants.a,
    role: 'support_supervisor',
  });
  const service = async (tenant: string, client: string) => ({
    authorization: `Bearer ${await issuer.token(`service-account-${client}`, {
      tenant_id: tenant,
      azp: client,
      principal_type: 'service',
    })}`,
  });
  const headers: Record<Who, { authorization: string }> = {
    person: person.headers,
    botA: await service(tenants.a, 'lavin-voice-bot'),
    botB: await service(tenants.b, 'lavin-voice-bot'),
    worker: await service(tenants.a, 'lavin-worker'),
  };
  return { headers, personId: person.id };
}

async function startApp(pool: pg.Pool, issuer: TestIssuer) {
  const audit = createAuditStore(pool);
  return buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    features: { enabled: (tenantId, key) => isFeatureEnabled(pool, tenantId, key) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [ctiRoutes({ pool, audit }), supportRoutes({ pool, audit })],
  });
}

export async function startBotToolsWorld() {
  const started = await startMigratedDatabase(10);
  const pool = started.pool;
  const tenants = { a: randomUUID(), b: randomUUID() };
  const connections = { a: randomUUID(), b: randomUUID() };
  const issuer = await createTestIssuer();
  for (const key of ['a', 'b'] as const) await seedTenant(pool, tenants[key], connections[key]);
  const cases = await seedData(pool, tenants);
  const { headers, personId } = await seedHeaders(pool, issuer, tenants);
  const app = await startApp(pool, issuer);
  let sequence = 0;
  return {
    pool,
    app,
    tenants,
    cases,
    headers,
    personId,
    /** A live inbound call to the bot as cti-gateway records it; linkedid = the caller's channel. */
    async liveCall(key: Key, input: { from?: string; ended?: boolean } = {}) {
      const linkedid = `1766000000.${(sequence += 1)}`;
      const id = await insertRow(
        pool,
        `INSERT INTO call.call (tenant_id, connection_id, linkedid, direction, caller_number,
           callee_number, started_at, ended_at) VALUES ($1, $2, $3, 'inbound', $4, '6000', now(),
           CASE WHEN $5 THEN now() END)`,
        [tenants[key], connections[key], linkedid, input.from ?? CALLER, input.ended ?? false],
      );
      return { id, channel: linkedid };
    },
    async stop() {
      await app.close();
      await pool.end();
      await started.database.container.stop();
    },
  };
}

export type BotToolsWorld = Awaited<ReturnType<typeof startBotToolsWorld>>;

/** The call ends without an agent; the end-of-call follow-up runs on it. */
export async function endCall(world: BotToolsWorld, callId: string) {
  await world.pool.query('UPDATE call.call SET ended_at = now() WHERE id = $1', [callId]);
  const event = createEvent({
    tenant_id: world.tenants.a,
    event_type: 'call.ended.v1',
    schema_version: 1,
    aggregate_type: 'call',
    aggregate_id: callId,
    aggregate_version: 3,
    correlation_id: randomUUID(),
    actor: { type: 'system', id: 'cti-gateway' },
    payload: { call_id: callId },
  });
  await transaction(world.pool, async (tx) => {
    await writeOutbox(tx, event);
    await callFollowUp()(event as EventEnvelope, tx);
  });
}
