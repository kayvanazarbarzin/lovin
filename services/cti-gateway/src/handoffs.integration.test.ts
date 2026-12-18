// @integration — T-559 voice bot hand-off claims on a migrated database with stand-in drivers (the
// PBX path runs in voice-bot's PBX test): a fresh request is redirected once to the tenant's target
// in the connection's outbound context; one older than the TTL expires without a redirect, so none
// lands after the bot let the call go; a PBX error marks it failed; a connection without a running
// driver keeps its request.
import { randomUUID } from 'node:crypto';
import {
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import type { PbxDriver } from './driver.ts';
import { handoffPending } from './handoffs.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const connections = { running: randomUUID(), idle: randomUUID() };
let database: LavinDatabase;
let pool: pg.Pool;

beforeAll(async () => {
  database = await startLavinDatabase();
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool(database.app);
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'handoff', 'Handoff')", [tenant]);
  for (const id of Object.values(connections))
    await pool.query(
      `INSERT INTO call.pbx_connection (id, tenant_id, name, host, port, tls, inbound_contexts, outbound_context)
       VALUES ($1, $2, $3, 'pbx', 5038, false, '{from-trunk}', 'agents')`,
      [id, tenant, id],
    );
}, 300_000);

afterAll(async () => {
  await pool?.end();
  await database?.container.stop();
});

/** A bot call with a hand-off request `ageSeconds` old on `connection`. */
async function request(connection: string, ageSeconds = 0) {
  const linkedid = `1765000000.${Math.floor(Math.random() * 1e6)}`;
  const { rows } = await pool.query<{ id: string }>(
    `WITH c AS (INSERT INTO call.call (tenant_id, connection_id, linkedid, direction, started_at)
                VALUES ($1, $2, $3, 'inbound', now()) RETURNING id)
     INSERT INTO call.handoff_request (tenant_id, call_id, connection_id, channel, extension, reason,
       requested_at, retain_until)
     SELECT $1, c.id, $2, $3, '5000', 'handoff', now() - make_interval(secs => $4), now() + interval '1 day'
       FROM c RETURNING id`,
    [tenant, connection, linkedid, ageSeconds],
  );
  return { id: rows[0]?.id as string, channel: linkedid };
}

const state = async (id: string) =>
  (
    await pool.query<{ status: string; error: string | null; sent: boolean }>(
      'SELECT status, error, sent_at IS NOT NULL AS sent FROM call.handoff_request WHERE id = $1',
      [id],
    )
  ).rows[0];

function driver(fail = false) {
  const transfers: unknown[] = [];
  const stub = {
    transfer: async (input: unknown) => {
      transfers.push(input);
      if (fail) throw new Error('Channel not found');
    },
  } as Partial<PbxDriver> as PbxDriver;
  return { transfers, drivers: new Map([[connections.running, stub]]) };
}

describe('voice bot hand-off claims', () => {
  it('redirects a fresh request once to the target in the outbound context', async () => {
    const fresh = await request(connections.running);
    const { transfers, drivers } = driver();
    await handoffPending(pool, drivers);
    await handoffPending(pool, drivers);
    expect(transfers).toEqual([{ channel: fresh.channel, extension: '5000', context: 'agents' }]);
    expect(await state(fresh.id)).toEqual({ status: 'sent', error: null, sent: true });
  });

  it('expires a request older than the TTL without a redirect', async () => {
    const stale = await request(connections.running, 25);
    const { transfers, drivers } = driver();
    await handoffPending(pool, drivers);
    expect(transfers).toEqual([]);
    expect(await state(stale.id)).toEqual({ status: 'expired', error: null, sent: false });
  });

  it('marks a request the PBX refused as failed, and leaves other connections’ requests', async () => {
    const refused = await request(connections.running);
    const waiting = await request(connections.idle);
    const { drivers } = driver(true);
    await handoffPending(pool, drivers);
    expect(await state(refused.id)).toEqual({
      status: 'failed',
      error: 'PBX_ERROR: Channel not found',
      sent: false,
    });
    expect(await state(waiting.id)).toEqual({ status: 'requested', error: null, sent: false });
  });
});
