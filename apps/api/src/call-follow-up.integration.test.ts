// @integration — T-217 on real engines (migrated Lavin DB with the permission matrix, Flowable 7.2
// with the outbox listener): a missed inbound call opens exactly one callback task even when its
// `call.ended.v1` is delivered again; a call from a complaint queue opens one case whose complaint
// process starts with its SLA timer; both reach the caller's Timeline 360.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import { complaintSeverity, supportComplaint, toBpmnXml, toDmnXml } from '@lavin/bpmn';
import { createEvent, writeOutbox, type EventEnvelope } from '@lavin/events';
import { CALL_FOLLOW_UP_KEY, CATALOG, syncDefinitions } from '@lavin/settings';
import {
  createTestIssuer,
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import pg from 'pg';
import { Network, type StartedNetwork } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { contactTimeline } from './modules/crm/timeline.ts';
import { callFollowUp } from './modules/cti/index.ts';
import { startComplaint } from './modules/support/index.ts';
import { eventPump, seedOrganization, startEngine } from './test-support/slice.ts';

disableRyukOnWindows();
const issuer = await createTestIssuer();
const tenant = randomUUID();
const contactRef = '700000000000000001';
const caller = '+989121234567';
let network: StartedNetwork;
let bpm: Awaited<ReturnType<typeof startEngine>>;
let database: LavinDatabase;
let pool: pg.Pool;
let org: Awaited<ReturnType<typeof seedOrganization>>;
let connection: string;
let settle: () => Promise<void>;

async function seedTelephony() {
  await syncDefinitions(pool, CATALOG);
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ($1, $2, 'prod', $3, 1, 'active', $4)`,
    [
      CALL_FOLLOW_UP_KEY,
      tenant,
      JSON.stringify({ missed_call_board: 'support', complaint_queues: ['complaints'] }),
      randomUUID(),
    ],
  );
  await pool.query(
    `INSERT INTO cust.identity
       (tenant_id, crm_contact_id, identity_type, identity_value, confidence, verification, linked_by)
     VALUES ($1, $2, 'phone', $3, 1, 'agent_confirmed', 'test')`,
    [tenant, contactRef, caller],
  );
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO call.pbx_connection (tenant_id, name, host, port)
     VALUES ($1, 'PBX', 'pbx.internal', 5038) RETURNING id`,
    [tenant],
  );
  connection = rows[0]?.id ?? '';
}

beforeAll(async () => {
  network = await new Network().start();
  [database, bpm] = await Promise.all([startLavinDatabase(), startEngine(network)]);
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  pool = new pg.Pool({ ...database.app, max: 8 });
  org = await seedOrganization(pool, issuer, tenant);
  await seedTelephony();
  const hour = { critical: 'PT1H', high: 'PT1H', medium: 'PT1H', low: 'PT1H' };
  await bpm.flowable.deploy('complaint-severity', await toDmnXml(complaintSeverity(hour)), 'dmn');
  await bpm.flowable.deploy('complaint', await toBpmnXml(supportComplaint));
  // The pump hands every event to every consumer twice: the replay check of each run.
  settle = eventPump({ lavin: pool, bpm }, tenant, [
    ['cti-follow-up', callFollowUp()],
    ['support-starter', startComplaint(bpm.flowable)],
  ]);
}, 900_000);

afterAll(async () => {
  await Promise.all([pool?.end(), bpm?.data.end()]);
  await Promise.all([bpm?.engine.stop(), database?.container.stop()]);
  await bpm?.database.stop();
  await network?.stop();
}, 120_000);

interface EndedCall {
  queue?: string;
  agent?: { extension: string; userId: string };
  disposition: 'answered' | 'missed';
}

/** An ended inbound call and its `call.ended.v1`, as the CTI gateway writes them. */
async function endedCall(input: EndedCall) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO call.call (tenant_id, connection_id, linkedid, direction, caller_number,
                              callee_number, queue, extension, agent_user_id, started_at,
                              answered_at, ended_at, disposition, version)
       VALUES ($1, $2, $3, 'inbound', $4, '1000', $5, $6, $7, now() - interval '2 minutes',
               CASE WHEN $8 = 'answered' THEN now() - interval '1 minute' END, now(), $8, 3)
       RETURNING id`,
      [
        tenant,
        connection,
        randomUUID(),
        caller,
        input.queue ?? null,
        input.agent?.extension ?? null,
        input.agent?.userId ?? null,
        input.disposition,
      ],
    );
    const id = rows[0]?.id ?? '';
    await writeOutbox(
      client,
      createEvent({
        tenant_id: tenant,
        event_type: 'call.ended.v1',
        schema_version: 1,
        aggregate_type: 'call',
        aggregate_id: id,
        aggregate_version: 3,
        correlation_id: randomUUID(),
        actor: { type: 'service', id: 'cti-gateway' },
        payload: { connection_id: connection, disposition: input.disposition },
      }),
    );
    await client.query('COMMIT');
    return id;
  } finally {
    client.release();
  }
}

async function replayEnded(callId: string) {
  const { rows } = await pool.query<Record<string, unknown>>(
    `SELECT * FROM evnt.outbox WHERE event_type = 'call.ended.v1' AND aggregate_id = $1`,
    [callId],
  );
  const row = rows[0] ?? {};
  const event = {
    ...row,
    event_id: row['id'],
    occurred_at: (row['occurred_at'] as Date).toISOString(),
  } as unknown as EventEnvelope;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await callFollowUp()(event, client);
    await client.query('COMMIT');
  } finally {
    client.release();
  }
}

async function callLink(callId: string) {
  const { rows } = await pool.query<{ related_type: string; related_id: string }>(
    'SELECT related_type, related_id FROM call.call WHERE id = $1',
    [callId],
  );
  return rows[0];
}

const supervisorAccess = () =>
  loadAccess(pool, {
    kind: 'user',
    subject: org.people.supervisor.subject,
    tenantId: tenant,
    groups: [],
  });

describe('T-217 missed call → task, complaint call → case', () => {
  let task = '';
  let ticket = '';

  it('opens exactly one callback task for a missed call, also when the event comes again', async () => {
    const callId = await endedCall({ disposition: 'missed' });
    await settle();
    // A replay that the inbox no longer dedupes (e.g. `pnpm events:replay`): the call link stops it.
    await replayEnded(callId);
    const { rows } = await pool.query(
      `SELECT id, board_id, team_id, related_type, related_id, kind FROM task.task
        WHERE tenant_id = $1 AND board_id = $2`,
      [tenant, org.support.id],
    );
    expect(rows).toEqual([
      expect.objectContaining({
        board_id: org.support.id,
        team_id: org.teams.support,
        kind: 'standalone',
        related_type: 'contact',
        related_id: contactRef,
      }),
    ]);
    task = String(rows[0]?.id);
    expect(await callLink(callId)).toEqual({ related_type: 'task', related_id: task });
    const created = await pool.query(
      `SELECT 1 FROM evnt.outbox WHERE event_type = 'task.created.v1' AND aggregate_id = $1`,
      [task],
    );
    expect(created.rowCount).toBe(1);
  });

  it('opens nothing for an inbound call an agent answered outside complaint queues', async () => {
    const callId = await endedCall({
      disposition: 'answered',
      queue: 'sales',
      agent: { extension: '101', userId: org.people.agent.id },
    });
    await settle();
    expect(await callLink(callId)).toEqual({ related_type: null, related_id: null });
  });

  it('opens one complaint case with its SLA timer for a call from a complaint queue', async () => {
    const callId = await endedCall({
      disposition: 'answered',
      queue: 'complaints',
      agent: { extension: '101', userId: org.people.agent.id },
    });
    await settle();
    const { rows } = await pool.query<Record<string, string>>(
      `SELECT id, source, source_ref, crm_contact_id, team_id, assignee_id, status,
              process_instance_id FROM care.ticket WHERE tenant_id = $1`,
      [tenant],
    );
    expect(rows).toEqual([
      expect.objectContaining({
        source: 'phone',
        source_ref: callId,
        crm_contact_id: contactRef,
        team_id: org.teams.support,
        assignee_id: org.people.agent.id,
        status: 'assigned',
        process_instance_id: expect.any(String),
      }),
    ]);
    ticket = String(rows[0]?.id);
    expect(await callLink(callId)).toEqual({ related_type: 'case', related_id: ticket });
    expect(await bpm.flowable.timers(String(rows[0]?.process_instance_id))).toHaveLength(1);
  }, 120_000);

  it('shows the task, the case and the answered call on the Timeline 360', async () => {
    const result = await contactTimeline(pool, await supervisorAccess(), {
      contactId: randomUUID(),
      contactRef,
      limit: 50,
    });
    const shown = result.items.map((item) => `${item.type}:${item.id}`);
    expect(shown).toEqual(expect.arrayContaining([`task:${task}`, `case:${ticket}`]));
    expect(result.items.filter((item) => item.type === 'call')).toHaveLength(1);
  });
});
