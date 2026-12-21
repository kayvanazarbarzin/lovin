// @integration — KPI-09 (T-212) on real infrastructure: migrated PostgreSQL, NATS JetStream, Valkey,
// GreenMail, a Bale Bot API stand-in and a Rubika stand-in, with the worker running its channel
// consumers. While Rubika is down its circuit breaker opens and its sends wait (no more provider
// calls, no dead letters); Bale and email sends meanwhile go out at normal latency. Once Rubika is
// back, every waiting send goes out exactly once.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEvent, writeOutbox } from '@lavin/events';
import { kekFromBytes, storeSecret } from '@lavin/settings';
import {
  disableRyukOnWindows,
  freePort,
  startGreenMail,
  startLavinDatabase,
  startOnFreePorts,
  startValkey,
  type LavinDatabase,
  type StartedGreenMail,
  type StartedValkey,
} from '@lavin/test-kit';
import pg from 'pg';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from './config.ts';
import {
  migrateAndSeedMatrix,
  seedTenant,
  startFakeBale,
  type FakeBale,
  type Seeded,
} from './test-support/notify.ts';
import { startWorker, type Worker } from './worker.ts';

disableRyukOnWindows();
const NATS_IMAGE =
  'nats:2.10.29-alpine@sha256:b83efabe3e7def1e0a4a31ec6e078999bb17c80363f881df35edc70fcb6bb927';
const FROM = 'kpi@lavin.test';
const CUSTOMER = 'customer@lavin.test';
const RUBIKA_TOKEN = randomBytes(24).toString('hex');
/** Normal send latency on this stack is well under a second; a blocked channel would add the
 * provider timeout (10 s) or the open period (30 s). */
const NORMAL_LATENCY_MS = 3_000;
const natsPassword = randomBytes(16).toString('hex');
const kekBytes = randomBytes(32);
const rubikaAccount = randomUUID();
let database: LavinDatabase;
let mail: StartedGreenMail;
let nats: StartedTestContainer;
let valkey: StartedValkey;
let pool: pg.Pool;
let bale: FakeBale;
let seeded: Seeded;
let worker: Worker | undefined;
let kekDir: string;
const rubika = { down: true, failed: 0, sent: [] as string[], server: null as Server | null };

/** Rubika stand-in: while down every call gets a 503 page (no JSON answer → `unreachable`);
 * `failed` counts refused sends. */
async function startRubika() {
  rubika.server = createServer((request, response) => {
    let text = '';
    request.on('data', (chunk: Buffer) => (text += chunk.toString()));
    request.on('end', () => {
      if (rubika.down || request.url !== `/${RUBIKA_TOKEN}/sendMessage`) {
        if (request.url?.endsWith('/sendMessage')) rubika.failed += 1; // not the health job's getMe
        response.writeHead(503, { 'content-type': 'text/html' }).end('<h1>down</h1>');
        return;
      }
      rubika.sent.push(String((JSON.parse(text) as { text?: string }).text));
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ status: 'OK', data: { message_id: String(rubika.sent.length) } }));
    });
  });
  await new Promise<void>((done) => rubika.server?.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(rubika.server.address() as AddressInfo).port}`;
}

async function startNats() {
  return startOnFreePorts(async () =>
    new GenericContainer(NATS_IMAGE)
      .withCommand(['-js', '--user', 'lavin', '--pass', natsPassword])
      .withExposedPorts({ container: 4222, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/Server is ready/))
      .start(),
  );
}

async function addRubikaAccount(tenant: string) {
  const kek = kekFromBytes(kekBytes);
  await storeSecret(pool, kek, { tenantId: tenant, name: 'chnl.rubika_kpi' }, RUBIKA_TOKEN);
  const verified = { text: { supported: true, verified_at: '2026-12-01T00:00:00Z' } };
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, credential_ref,
       mode, capabilities, status)
     SELECT $1, $2, 'rubika', $3, 'روبیکا', id, 'webhook', $4, 'active' FROM conf.secret_ref
      WHERE tenant_id = $2 AND name = 'chnl.rubika_kpi'`,
    [rubikaAccount, tenant, randomBytes(32).toString('base64url'), verified],
  );
}

beforeAll(async () => {
  let rubikaUrl: string;
  [database, mail, nats, valkey, bale, rubikaUrl] = await Promise.all([
    startLavinDatabase(),
    startGreenMail([FROM, CUSTOMER]),
    startNats(),
    startValkey(),
    startFakeBale(),
    startRubika(),
  ]);
  bale.down = false;
  await migrateAndSeedMatrix(database.migrator);
  pool = new pg.Pool({ ...database.app, max: 6 });
  const kek = kekFromBytes(kekBytes);
  seeded = await seedTenant({ pool, kek, mail }, { from: FROM, first: CUSTOMER, second: FROM });
  await addRubikaAccount(seeded.tenant);
  kekDir = await mkdtemp(join(tmpdir(), 'lavin-kek-'));
  await writeFile(join(kekDir, 'lavin.kek'), kekBytes.toString('base64'));
  const env = {
    POSTGRES_HOST: String(database.app.host),
    POSTGRES_PORT: String(database.app.port),
    LAVIN_APP_DB_PASSWORD: String(database.app.password),
    NATS_HOST: nats.getHost(),
    NATS_PORT: String(nats.getMappedPort(4222)),
    NATS_PASSWORD: natsPassword,
    LAVIN_TENANT_ID: seeded.tenant,
    LAVIN_KEK_FILE: join(kekDir, 'lavin.kek'),
    CHANNEL_PUBLIC_URL: 'https://channels.lavin.test',
    BALE_API_URL: bale.url,
    RUBIKA_API_URL: rubikaUrl,
    VALKEY_HOST: valkey.host,
    VALKEY_PORT: String(valkey.port),
    VALKEY_PASSWORD: valkey.password,
    WORKER_HEALTH_PORT: '0',
  };
  worker = await startWorker(loadConfig(env), () => undefined);
}, 600_000);

afterAll(async () => {
  await worker?.stop();
  await pool?.end();
  await bale?.close();
  rubika.server?.close();
  await Promise.all([database?.container.stop(), mail?.stop(), nats?.stop(), valkey?.stop()]);
  if (kekDir) await rm(kekDir, { recursive: true, force: true });
}, 120_000);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check: () => Promise<boolean> | boolean, timeoutMs: number) {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await sleep(50))
    if (await check()) return;
  throw new Error('condition not reached in time');
}

async function requestSends(payloads: Record<string, unknown>[]) {
  const client = await pool.connect();
  try {
    for (const payload of payloads) {
      const event = createEvent({
        tenant_id: seeded.tenant,
        event_type: 'message.send.requested.v1',
        schema_version: 1,
        aggregate_type: 'message',
        aggregate_id: String(payload['client_msg_id']),
        aggregate_version: 1,
        correlation_id: randomUUID(),
        actor: { type: 'system', id: 'kpi-09' },
        payload,
      });
      await writeOutbox(client, event);
    }
  } finally {
    client.release();
  }
}

/** Latest receipt status per client_msg_id. */
async function statuses(clientMsgIds: string[]) {
  const { rows } = await pool.query<{ client_msg_id: string; status: string }>(
    `SELECT m.client_msg_id, (SELECT r.status FROM chnl.delivery_receipt r WHERE r.message_id = m.id
                               ORDER BY r.at DESC, r.id DESC LIMIT 1) AS status
       FROM chnl.message m WHERE m.client_msg_id = ANY($1::uuid[])`,
    [clientMsgIds],
  );
  return rows;
}

const allSent = async (ids: string[]) =>
  (await statuses(ids)).filter((row) => row.status === 'sent').length === ids.length;

describe('KPI-09: one channel down does not stop the others (T-212)', () => {
  it('Rubika waits behind its open breaker; Bale and email keep normal latency; Rubika resumes once', async () => {
    const rubikaSends = [1, 2, 3].map((n) => ({
      channel: 'rubika',
      account_id: rubikaAccount,
      chat_id: 'b0CustomerChat01',
      text: `روبیکا ${n}`,
      client_msg_id: randomUUID(),
    }));
    await requestSends(rubikaSends);
    // Five consecutive failures open the breaker; after that Rubika is not called again.
    await waitFor(() => rubika.failed >= 5, 60_000);
    await sleep(3_000);
    expect(rubika.failed).toBe(5);

    const baleSends = [1, 2, 3].map((n) => ({
      channel: 'bale',
      account_id: seeded.baleAccount,
      chat_id: '1001',
      text: `بله ${n}`,
      client_msg_id: randomUUID(),
    }));
    const emailSends = [1, 2, 3].map((n) => ({
      channel: 'email',
      account_id: seeded.emailAccount,
      to: CUSTOMER,
      subject: `ایمیل ${n}`,
      text: 'متن',
      purpose: 'service',
      client_msg_id: randomUUID(),
    }));
    const others = [...baleSends, ...emailSends].map((send) => send.client_msg_id);
    const started = Date.now();
    await requestSends([...baleSends, ...emailSends]);
    await waitFor(() => allSent(others), 30_000);
    expect(Date.now() - started).toBeLessThan(NORMAL_LATENCY_MS);
    expect(rubika.sent).toEqual([]);

    // Recovery: after the open period one probe succeeds and the waiting sends go out once each.
    rubika.down = false;
    const waiting = rubikaSends.map((send) => send.client_msg_id);
    await waitFor(() => allSent(waiting), 90_000);
    expect([...rubika.sent].sort()).toEqual(['روبیکا 1', 'روبیکا 2', 'روبیکا 3']);
    const { rows } = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM evnt.dead_letter WHERE consumer LIKE 'channel-%'",
    );
    expect(rows[0]?.n).toBe(0);
    await sleep(2_000);
    expect(rubika.sent).toHaveLength(3); // no late second send
  }, 180_000);
});
