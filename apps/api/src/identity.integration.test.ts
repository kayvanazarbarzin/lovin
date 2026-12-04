// @integration — T-207 on a migrated database with the real permission matrix: a Bale customer who
// shares a phone known to exactly one CRM contact is linked with high confidence; a phone shared by
// two contacts gives suggestions only (no link, no merge); an agent of the conversation's team can
// confirm and unlink (audited, evented), an agent of another team sees nothing (404).
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import { receiveUpdate } from '@lavin/channel-gateway';
import { recordAggregateId } from '@lavin/crm-adapter';
import { handleOnce, type EventEnvelope } from '@lavin/events';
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
import { identityResolver, identityRoutes } from './modules/inbox/index.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const unit = randomUUID();
const [teamA, teamB] = [randomUUID(), randomUUID()];
const account = randomUUID();
const issuer = await createTestIssuer();
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
let agentA: TestPerson;
let agentB: TestPerson;

async function contact(recordId: string, fields: object) {
  await pool.query(
    `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, fields, changed_at)
     VALUES ($1, 'contact', $2, 1, $3, now())`,
    [tenant, recordId, JSON.stringify(fields)],
  );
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
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'id', 'هویت')", [tenant]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
  await pool.query(
    `INSERT INTO orgs.team (tenant_id, id, business_unit_id, name)
     VALUES ($1, $2, $4, 'پشتیبانی الف'), ($1, $3, $4, 'پشتیبانی ب')`,
    [tenant, teamA, teamB, unit],
  );
  const agent = (team: string) =>
    createPerson(pool, issuer, { tenantId: tenant, role: 'support_supervisor', teams: [team] });
  [agentA, agentB] = [await agent(teamA), await agent(teamB)];
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, status)
     VALUES ($1, $2, 'bale', $3, 'بله', 'active')`,
    [account, tenant, randomUUID() + randomUUID()],
  );
  await contact('701', { full_name: 'مریم احمدی', phone: '+989121111111' });
  await contact('702', { full_name: 'علی رضایی', phone: '+989122222222' });
  await contact('703', { full_name: 'علی رضایی', phone: '09122222222' });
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
    modules: [identityRoutes({ pool, audit })],
  });
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await database?.container.stop();
});

/** A Bale message sharing the sender's own phone; returns its conversation id. */
async function sharePhone(chatId: number, phone: string) {
  const message = {
    message_id: chatId,
    date: Math.floor(Date.now() / 1000),
    chat: { id: chatId, type: 'private' },
    from: { id: chatId },
    contact: { phone_number: phone, user_id: chatId },
  };
  await receiveUpdate(
    pool,
    { id: account, tenantId: tenant, provider: 'bale' },
    {
      update_id: chatId,
      message,
    },
  );
  const { rows } = await pool.query<EventEnvelope>(
    `SELECT o.id AS event_id, o.tenant_id, o.event_type, o.schema_version, o.aggregate_type,
            o.aggregate_id, o.aggregate_version::int, o.occurred_at, o.correlation_id,
            o.causation_id, o.actor, o.payload
       FROM evnt.outbox o JOIN chnl.message m ON m.id = o.aggregate_id
      WHERE o.event_type = 'message.received.v1' AND m.external_message_id = $1`,
    [`${chatId}:${chatId}`],
  );
  const event = rows[0];
  if (!event) throw new Error('no received event');
  const handler = identityResolver();
  await handleOnce({ pool, consumer: 'identity-resolver', handler }, event);
  await handleOnce({ pool, consumer: 'identity-resolver', handler }, event); // replay: no-op
  return (event.payload as { conversation_id: string }).conversation_id;
}

const call = (who: TestPerson, method: 'GET' | 'POST', url: string, payload?: object) =>
  app.inject({
    method,
    url: `/api/v1/inbox/conversations/${url}`,
    headers: who.headers,
    ...(payload ? { payload } : {}),
  });

async function events(conversationId: string) {
  const { rows } = await pool.query<{ change: string }>(
    `SELECT payload->>'change' AS change FROM evnt.outbox
      WHERE event_type = 'inbox.conversation.updated.v1' AND aggregate_id = $1 ORDER BY occurred_at`,
    [conversationId],
  );
  return rows.map((row) => row.change);
}

async function audits(conversationId: string) {
  const { rows } = await pool.query<{ action: string; changes: Record<string, unknown> }>(
    `SELECT action, changes FROM logs.audit_event WHERE entity_id = $1 AND outcome = 'success' ORDER BY seq`,
    [conversationId],
  );
  return rows;
}

describe('identity resolution (T-207)', () => {
  it('a phone known to exactly one contact links the Bale identity with high confidence', async () => {
    const conversation = await sharePhone(7001, '09121111111');
    const { rows } = await pool.query(
      `SELECT i.crm_contact_id, i.identity_type, i.identity_value, i.confidence::float AS confidence,
              i.verification FROM chnl.conversation c JOIN cust.identity i ON i.id = c.identity_id
        WHERE c.id = $1`,
      [conversation],
    );
    expect(rows).toEqual([
      {
        crm_contact_id: '701',
        identity_type: 'bale',
        identity_value: '7001',
        confidence: 0.95,
        verification: 'unverified',
      },
    ]);
    expect(await events(conversation)).toEqual(['identity_linked']);
  });

  it('an ambiguous phone only suggests; the team agent confirms and unlinks, another team gets 404', async () => {
    const conversation = await sharePhone(7002, '+98 912 222 2222');
    await pool.query('UPDATE chnl.conversation SET team_id = $2 WHERE id = $1', [
      conversation,
      teamA,
    ]);
    const linked = await pool.query('SELECT 1 FROM cust.identity WHERE identity_value = $1', [
      '7002',
    ]);
    expect(linked.rowCount).toBe(0);
    const contacts = await pool.query("SELECT 1 FROM sale.crm_record WHERE entity = 'contact'");
    expect(contacts.rowCount).toBe(3); // nothing merged

    expect((await call(agentB, 'GET', `${conversation}/identity`)).statusCode).toBe(404);
    const seen = await call(agentA, 'GET', `${conversation}/identity`);
    expect(seen.statusCode).toBe(200);
    const view = seen.json<{ linked: null; suggestions: { id: string; contact_id: string }[] }>();
    expect(view.linked).toBeNull();
    expect(view.suggestions.map((item) => item.contact_id).sort()).toEqual(
      [
        recordAggregateId(tenant, 'contact', '702'),
        recordAggregateId(tenant, 'contact', '703'),
      ].sort(),
    );

    const pick = { suggestion_id: view.suggestions[0]?.id };
    expect((await call(agentB, 'POST', `${conversation}/identity/confirm`, pick)).statusCode).toBe(
      404,
    );
    const confirmed = await call(agentA, 'POST', `${conversation}/identity/confirm`, pick);
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json()).toMatchObject({
      linked: { confidence: 1, verification: 'agent_confirmed' },
      suggestions: [],
    });
    const again = await call(agentA, 'POST', `${conversation}/identity/confirm`, pick);
    expect(again.statusCode).toBe(409);

    const unlinked = await call(agentA, 'POST', `${conversation}/identity/unlink`);
    expect(unlinked.json()).toEqual({ linked: null, suggestions: [] });
    expect((await call(agentA, 'POST', `${conversation}/identity/unlink`)).statusCode).toBe(409);

    const trail = await audits(conversation);
    expect(trail.map((row) => row.action)).toEqual([
      'inbox.identity.confirm',
      'inbox.identity.unlink',
    ]);
    expect(trail[0]?.changes['identity_id']).toBe(
      confirmed.json<{ linked: { identity_id: string } }>().linked.identity_id,
    );
    expect(await events(conversation)).toEqual(['identity_linked', 'identity_unlinked']);
    const denied = await pool.query(
      "SELECT 1 FROM logs.audit_event WHERE action = 'channels.inbox.assign' AND outcome = 'denied'",
    );
    expect(denied.rowCount).toBe(2);
  });
});
