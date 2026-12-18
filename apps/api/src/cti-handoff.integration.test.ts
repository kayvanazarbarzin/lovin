// @integration — T-559 voice bot hand-off on a migrated database with the real permission matrix.
// The bot's service principal (role service.voice-bot from the org install) hands off a live call:
// 202, one request with masked turns and the tenant's target, an event without text and an audit
// row; a second request → 409. An unknown, ended, answered or other tenant's call → 404; a tenant
// without a target → 409. Anyone but the bot → 403, also a person holding cti.call.transfer. The
// answering agent's call view and screen pop show the turns, which are cleared after the tenant's
// recording retention.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { loadAccess } from '@lavin/authz';
import { createEvent, writeOutbox } from '@lavin/events';
import { isFeatureEnabled, VOICE_BOT_DEFAULT } from '@lavin/settings';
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
import { transaction } from './db.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { ctiRoutes, grantVoiceBot, purgeExpiredHandoffTurns } from './modules/cti/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';
import { openStream } from './test-support/stream.ts';

disableRyukOnWindows();
const tenants = { a: randomUUID(), b: randomUUID() };
const connections = { a: randomUUID(), b: randomUUID() };
const headers = {} as Record<'botA' | 'botB' | 'worker', { authorization: string }>;
let pool: pg.Pool;
let stopDatabase: () => Promise<void>;
let app: Awaited<ReturnType<typeof buildApp>>;
let address = '';
let team = '';
type Who = 'agent' | 'otherAgent' | 'supervisor' | 'analyst';
const people = {} as Record<Who, TestPerson>;

async function seedTenant(key: 'a' | 'b', handoffExtension: string) {
  const tenant = tenants[key];
  await pool.query('INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, $2, $2)', [
    tenant,
    `handoff-${key}`,
  ]);
  await pool.query(
    `INSERT INTO call.pbx_connection (id, tenant_id, name, host, port, tls, inbound_contexts)
     VALUES ($1, $2, 'PBX', 'pbx', 5038, false, '{from-trunk}')`,
    [connections[key], tenant],
  );
  const settings = {
    'cti.voice_bot': { ...VOICE_BOT_DEFAULT, handoff_extension: handoffExtension },
    'cti.recording_retention_days': 30,
  };
  for (const [name, value] of Object.entries(settings))
    await pool.query(
      `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id,
         activated_at) VALUES ($1, $2, 'prod', $3, 1, 'active', $2, now())`,
      [name, tenant, JSON.stringify(value)],
    );
  await transaction(pool, (tx) => grantVoiceBot(tx, tenant));
}

async function seedPeople(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  const unit = (
    await pool.query<{ id: string }>(
      'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id',
      [tenants.a, 'واحد'],
    )
  ).rows[0]?.id as string;
  team = (
    await pool.query<{ id: string }>(
      'INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id',
      [tenants.a, unit, 'تیم'],
    )
  ).rows[0]?.id as string;
  const person = (role: string, scoped = false) =>
    createPerson(pool, issuer, {
      tenantId: tenants.a,
      role,
      teams: [team],
      businessUnitId: unit,
      ...(scoped ? { scope: { type: 'team' as const, id: team } } : {}),
    });
  people.agent = await person('cti_operator');
  people.otherAgent = await person('cti_operator');
  people.supervisor = await person('support_supervisor', true);
  people.analyst = await person('analyst');
  await pool.query(
    `INSERT INTO call.agent_extension (tenant_id, connection_id, extension, user_id)
     VALUES ($1, $2, '101', $3)`,
    [tenants.a, connections.a, people.agent.id],
  );
  const service = async (tenant: string, client: string) => ({
    authorization:
      'Bearer ' +
      (await issuer.token(`service-account-${client}`, {
        tenant_id: tenant,
        azp: client,
        principal_type: 'service',
      })),
  });
  headers.botA = await service(tenants.a, 'lavin-voice-bot');
  headers.botB = await service(tenants.b, 'lavin-voice-bot');
  headers.worker = await service(tenants.a, 'lavin-worker');
}

beforeAll(async () => {
  const started = await startMigratedDatabase(10);
  pool = started.pool;
  stopDatabase = () => started.database.container.stop().then(() => undefined);
  const issuer = await createTestIssuer();
  await seedTenant('a', '5000');
  await seedTenant('b', '');
  await seedPeople(issuer);
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    features: { enabled: (tenantId, key) => isFeatureEnabled(pool, tenantId, key) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [ctiRoutes({ pool, audit })],
  });
  address = await app.listen({ host: '127.0.0.1', port: 0 });
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await stopDatabase?.();
});

let sequence = 0;
/** A live inbound call as cti-gateway records it; its linkedid is the caller channel's id. */
async function liveCall(key: 'a' | 'b', ended = false) {
  const linkedid = `1765000000.${(sequence += 1)}`;
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO call.call (tenant_id, connection_id, linkedid, direction, caller_number,
       callee_number, started_at, ended_at) VALUES ($1, $2, $3, 'inbound', '+989121234567', '6000',
       now(), CASE WHEN $4 THEN now() END) RETURNING id`,
    [tenants[key], connections[key], linkedid, ended],
  );
  return { id: rows[0]?.id as string, channel: linkedid };
}

const TURNS = [
  { role: 'caller', text: 'شماره‌ام ۰۹۱۲ ۳۴۵ ۶۷۸۹ است، با کارشناس کار دارم' },
  { role: 'bot', text: 'لطفاً بگویید درباره چه موضوعی است.' },
  { role: 'caller', text: 'اپراتور' },
];

const handOff = (who: { authorization: string }, channel: string, extra: object = {}) =>
  app.inject({
    method: 'POST',
    url: '/api/v1/cti/calls/handoff',
    headers: who,
    payload: { channel_id: channel, reason: 'handoff', turns: TURNS, ...extra },
  });

const requests = (callId: string) =>
  pool.query('SELECT * FROM call.handoff_request WHERE call_id = $1', [callId]);

/** 101 answers: the call is now with the agent. */
const answer = (callId: string) =>
  pool.query("UPDATE call.call SET agent_user_id = $2, extension = '101' WHERE id = $1", [
    callId,
    people.agent.id,
  ]);

/** cti-gateway's ringing event for 101, which pops on the agent's stream. */
const ring = (callId: string) =>
  transaction(pool, (tx) =>
    writeOutbox(
      tx,
      createEvent({
        tenant_id: tenants.a,
        event_type: 'call.ringing.v1',
        schema_version: 1,
        aggregate_type: 'call',
        aggregate_id: callId,
        aggregate_version: 2,
        correlation_id: randomUUID(),
        actor: { type: 'system', id: 'cti-gateway' },
        payload: { call_id: callId, connection_id: connections.a, extension: '101' },
      }),
    ),
  );

const BOT_VIEW = {
  reason: 'handoff',
  status: 'requested',
  turns: [{ role: 'caller', text: 'شماره‌ام [#] است، با کارشناس کار دارم' }, ...TURNS.slice(1)],
};

describe('T-559 voice bot hand-off', () => {
  it('records one hand-off per call with masked turns, an event without text and an audit row', async () => {
    const call = await liveCall('a');
    const first = await handOff(headers.botA, call.channel);
    expect(first.statusCode).toBe(202);
    expect(first.json()).toMatchObject({ call_id: call.id, status: 'requested' });
    const [row] = (await requests(call.id)).rows;
    expect(row).toMatchObject({ channel: call.channel, extension: '5000', reason: 'handoff', status: 'requested' });
    expect(row.turns[0]).toEqual({ role: 'caller', text: 'شماره‌ام [#] است، با کارشناس کار دارم' });
    expect(row.turns.slice(1)).toEqual(TURNS.slice(1));
    const events = await pool.query(
      `SELECT payload, actor FROM evnt.outbox WHERE event_type = 'call.handoff.requested.v1'
         AND aggregate_id = $1`,
      [first.json().id],
    );
    expect(events.rows).toEqual([
      {
        payload: { call_id: call.id, request_id: first.json().id, reason: 'handoff' },
        actor: { type: 'service', id: 'lavin-voice-bot' },
      },
    ]);
    const audit = await pool.query(
      `SELECT actor_type, actor_id, outcome FROM logs.audit_event
        WHERE action = 'cti.call.transfer' AND entity_id = $1`,
      [call.id],
    );
    expect(audit.rows).toEqual([{ actor_type: 'service', actor_id: 'lavin-voice-bot', outcome: 'success' }]);

    const again = await handOff(headers.botA, call.channel, { reason: 'dtmf', turns: [] });
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('HANDOFF_EXISTS');
    expect((await requests(call.id)).rows).toHaveLength(1);
  });

  it('refuses unknown, ended and other tenants’ calls (404) and a tenant without a target (409)', async () => {
    const ended = await liveCall('a', true);
    const other = await liveCall('b');
    expect((await handOff(headers.botA, '1765000000.99999')).statusCode).toBe(404);
    expect((await handOff(headers.botA, ended.channel)).statusCode).toBe(404);
    expect((await handOff(headers.botA, other.channel)).statusCode).toBe(404);
    const noTarget = await handOff(headers.botB, other.channel);
    expect(noTarget.statusCode).toBe(409);
    expect(noTarget.json().code).toBe('NO_HANDOFF_TARGET');
    expect((await requests(ended.id)).rows).toEqual([]);
    expect((await requests(other.id)).rows).toEqual([]);
    const denied = await pool.query(
      `SELECT count(*)::int AS n FROM logs.audit_event
        WHERE tenant_id = $1 AND action = 'cti.call.transfer' AND outcome = 'denied'`,
      [tenants.a],
    );
    expect(denied.rows[0].n).toBeGreaterThanOrEqual(3);
  });

  it('refuses anyone but the bot (403) and a call already with an agent (404)', async () => {
    const call = await liveCall('a');
    expect((await handOff(people.analyst.headers, call.channel)).statusCode).toBe(403);
    expect((await handOff(headers.worker, call.channel)).statusCode).toBe(403);
    expect((await handOff(people.supervisor.headers, call.channel)).statusCode).toBe(403);
    expect((await handOff(headers.botA, 'channel-1', {})).statusCode).toBe(400);
    expect((await handOff(headers.botA, call.channel, { extension: '0912' })).statusCode).toBe(400);
    await answer(call.id);
    expect((await handOff(people.agent.headers, call.channel)).statusCode).toBe(403);
    expect((await handOff(headers.botA, call.channel)).statusCode).toBe(404);
    expect((await requests(call.id)).rows).toEqual([]);
  });

  it('shows the reason and the masked turns on the answering agent’s view and screen pop', async () => {
    const call = await liveCall('a');
    expect((await handOff(headers.botA, call.channel)).statusCode).toBe(202);
    const pop = openStream(`${address}/api/v1/cti/stream`, people.agent);
    await sleep(500);
    await ring(call.id);
    const text = await pop.until((data) => data.includes('screen_pop'));
    const data = text.split('\n').find((line) => line.startsWith('data:')) ?? 'data:{}';
    expect(JSON.parse(data.slice(5)).bot).toEqual(BOT_VIEW);
    await answer(call.id);
    const view = (who: TestPerson) =>
      app.inject({ method: 'GET', url: `/api/v1/cti/calls/${call.id}`, headers: who.headers });
    const own = await view(people.agent);
    expect(own.statusCode).toBe(200);
    expect(own.json().bot).toEqual(BOT_VIEW);
    expect((await view(people.otherAgent)).statusCode).toBe(404);
  });

  it('keeps the turns for the tenant’s recording retention, then clears them with an audit row', async () => {
    const call = await liveCall('a');
    expect((await handOff(headers.botA, call.channel)).statusCode).toBe(202);
    const [kept] = (
      await pool.query<{ days: string }>(
        `SELECT extract(day FROM retain_until - requested_at)::text AS days
           FROM call.handoff_request WHERE call_id = $1`,
        [call.id],
      )
    ).rows;
    expect(kept?.days).toBe('30');
    await pool.query(
      "UPDATE call.handoff_request SET retain_until = now() - interval '1 second' WHERE call_id = $1",
      [call.id],
    );
    expect(await purgeExpiredHandoffTurns(pool)).toBe(false);
    expect((await requests(call.id)).rows[0]).toMatchObject({ reason: 'handoff', turns: [] });
    const audit = await pool.query(
      `SELECT actor_type FROM logs.audit_event
        WHERE action = 'cti.handoff.turns_deleted' AND entity_id = $1`,
      [call.id],
    );
    expect(audit.rows).toEqual([{ actor_type: 'system' }]);
  });

  it('grants the bot role again with the same single permission and binding', async () => {
    await transaction(pool, (tx) => grantVoiceBot(tx, tenants.a));
    const { rows } = await pool.query(
      `SELECT r.key, array_agg(p.permission_key) AS permissions,
              (SELECT count(*)::int FROM auth.role_binding b WHERE b.tenant_id = r.tenant_id
                 AND b.principal_type = 'service' AND b.principal_id = 'lavin-voice-bot') AS bindings
         FROM auth.role r JOIN auth.role_permission p ON p.role_id = r.id
        WHERE r.tenant_id = $1 AND r.key = 'service.voice-bot' GROUP BY r.id`,
      [tenants.a],
    );
    expect(rows).toEqual([
      { key: 'service.voice-bot', permissions: ['cti.call.transfer'], bindings: 1 },
    ]);
  });
});
