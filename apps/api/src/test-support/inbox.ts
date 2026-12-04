// Test support for the inbox integration tests (not exported): a migrated Lavin DB with the real
// permission matrix, two support teams of one unit (a supervisor each, an agent of team A), an active
// webchat account, the inbox API listening on a free port (for SSE) and helpers that read the
// audit trail and the outbox.
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import { storeInbound } from '@lavin/channel-gateway';
import { handleOnce, type EventEnvelope } from '@lavin/events';
import { CATALOG, syncDefinitions } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type TestPerson,
} from '@lavin/test-kit';
import pg from 'pg';
import { migrate } from '../../../../tools/db-migrate/src/index.ts';
import { buildApp } from '../app.ts';
import { createTokenVerifier } from '../auth.ts';
import { createAuditStore } from '../modules/audit/index.ts';
import { inboxRouter, inboxRoutes } from '../modules/inbox/index.ts';

disableRyukOnWindows();

type Method = 'GET' | 'POST' | 'PUT';

async function seedOrg(pool: pg.Pool) {
  const [tenant, unit, teamA, teamB, account] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'inbox', 'صندوق')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
  await pool.query(
    `INSERT INTO orgs.team (tenant_id, id, business_unit_id, name)
     VALUES ($1, $2, $4, 'پشتیبانی الف'), ($1, $3, $4, 'پشتیبانی ب')`,
    [tenant, teamA, teamB, unit],
  );
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, status)
     VALUES ($1, $2, 'webchat', $3, 'وب‌چت', 'active')`,
    [account, tenant, randomBytes(32).toString('base64url')],
  );
  return { tenant, teamA, teamB, account };
}

async function startDatabase() {
  const database = await startLavinDatabase();
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  const pool = new pg.Pool({ ...database.app, max: 8 });
  await syncDefinitions(pool, CATALOG);
  return { database, pool };
}

export async function startInboxApi() {
  const { database, pool } = await startDatabase();
  const org = await seedOrg(pool);
  const issuer = await createTestIssuer();
  const person = (role: string, team: string) =>
    createPerson(pool, issuer, { tenantId: org.tenant, role, teams: [team] });
  const people = {
    supervisorA: await person('support_supervisor', org.teamA),
    supervisorB: await person('support_supervisor', org.teamB),
    agentA: await person('support_agent', org.teamA),
  };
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
    modules: [inboxRoutes({ pool, audit })],
  });
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  return {
    inbound: inboundHelper({ pool, tenant: org.tenant, account: org.account }),
    call: caller(app),
    ...readers(pool),
    app,
    pool,
    people,
    teamA: org.teamA,
    stream: (who: TestPerson) => openStream(`${address}/api/v1/inbox/stream`, who),
    close: async () => {
      await app.close();
      await pool.end();
      await database.container.stop();
    },
  };
}
export type InboxApi = Awaited<ReturnType<typeof startInboxApi>>;

type App = Awaited<ReturnType<typeof buildApp>>;

interface Place {
  team?: string | undefined;
  assignee?: string | undefined;
  chatId?: string | undefined;
}

function outboxReader(pool: pg.Pool) {
  return async (type: string, aggregateId: string) =>
    pool.query<EventEnvelope>(
      `SELECT id AS event_id, tenant_id, event_type, schema_version, aggregate_type, aggregate_id,
              aggregate_version::int, occurred_at, correlation_id, causation_id, actor, payload
         FROM evnt.outbox WHERE event_type = $1 AND aggregate_id::text = $2
        ORDER BY occurred_at, id`,
      [type, aggregateId],
    );
}

/** A webchat message from a new visitor (or `chatId`), routed; returns its conversation id. */
function inboundHelper(input: { pool: pg.Pool; tenant: string; account: string }) {
  const { pool } = input;
  const outbox = outboxReader(pool);
  // Provider dates have one-second precision: one second apart (in the past, before any agent
  // note or reply) keeps the thread order stable.
  let second = Math.floor(Date.now() / 1000) - 3600;
  return async (text: string, place: Place = {}) => {
    const externalId = `webchat:${randomUUID()}`;
    const account = { id: input.account, tenantId: input.tenant, provider: 'webchat' as const };
    const chatId = place.chatId ?? randomUUID();
    second += 1;
    const date = second;
    const message = { chatId, externalId, senderId: null, text, attachments: [], date };
    await storeInbound(pool, account, message);
    const { rows } = await pool.query<{ id: string; conversation_id: string }>(
      'SELECT id, conversation_id FROM chnl.message WHERE external_message_id = $1',
      [externalId],
    );
    const stored = rows[0];
    if (!stored) throw new Error('inbound message not stored');
    const event = (await outbox('message.received.v1', stored.id)).rows[0];
    if (!event) throw new Error('no received event');
    await handleOnce({ pool, consumer: 'inbox-router', handler: inboxRouter() }, event);
    await pool.query(
      `UPDATE chnl.conversation SET team_id = coalesce($2, team_id),
              assignee_id = coalesce($3, assignee_id) WHERE id = $1`,
      [stored.conversation_id, place.team ?? null, place.assignee ?? null],
    );
    return stored.conversation_id;
  };
}

function caller(app: App) {
  return (who: TestPerson, method: Method, path: string, payload?: Record<string, unknown>) => {
    // `ifMatch` in the payload becomes the If-Match header (tests of stale versions).
    const { ifMatch, ...body } = payload ?? {};
    return app.inject({
      method,
      url: `/api/v1/inbox/conversations${path && !path.startsWith('?') ? '/' : ''}${path}`,
      headers: { ...who.headers, ...(typeof ifMatch === 'string' ? { 'if-match': ifMatch } : {}) },
      ...(payload ? { payload: body } : {}),
    });
  };
}

function readers(pool: pg.Pool) {
  const outbox = outboxReader(pool);
  return {
    audits: async (conversationId: string) => {
      const { rows } = await pool.query<{ action: string }>(
        `SELECT action FROM logs.audit_event
          WHERE entity_id = $1 AND outcome = 'success' ORDER BY seq`,
        [conversationId],
      );
      return rows.map((row) => row.action);
    },
    deniedCount: async (action: string) =>
      (
        await pool.query(
          "SELECT 1 FROM logs.audit_event WHERE action = $1 AND outcome = 'denied'",
          [action],
        )
      ).rowCount,
    changes: async (conversationId: string) =>
      (await outbox('inbox.conversation.updated.v1', conversationId)).rows.map(
        (row) => (row.payload as { change: string }).change,
      ),
    breaches: async (conversationId: string) =>
      (await outbox('inbox.sla.breached.v1', conversationId)).rowCount,
    /** Payloads of `message.send.requested.v1` for messages of this conversation. */
    sendRequests: async (conversationId: string) => {
      const { rows } = await pool.query<{ payload: object }>(
        `SELECT o.payload FROM evnt.outbox o JOIN chnl.message m ON m.id::text = o.aggregate_id::text
          WHERE o.event_type = 'message.send.requested.v1' AND m.conversation_id = $1`,
        [conversationId],
      );
      return rows.map((row) => row.payload);
    },
  };
}

/** Reads an SSE response in the background; `until` resolves with the text seen so far. */
function openStream(url: string, who: TestPerson) {
  const controller = new AbortController();
  let text = '';
  const reading = (async () => {
    const response = await fetch(url, { headers: who.headers, signal: controller.signal });
    const decoder = new TextDecoder();
    for await (const chunk of response.body as AsyncIterable<Uint8Array>)
      text += decoder.decode(chunk, { stream: true });
  })().catch(() => undefined);
  return {
    until: async (done: (data: string) => boolean, timeoutMs = 10_000) => {
      const end = Date.now() + timeoutMs;
      while (!done(text) && Date.now() < end)
        await new Promise((resolve) => setTimeout(resolve, 100));
      controller.abort();
      await reading;
      return text;
    },
  };
}
