// @integration — T-122 on real infrastructure: migrated PostgreSQL, NATS JetStream, GreenMail and a
// fake Bale Bot API, with the worker running its consumers. One escalation request delivered twice
// must give exactly one notification per recipient and channel; while Bale keeps failing, email
// and in-app are delivered anyway and Bale succeeds on a later retry, still only once.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  connectEventBus,
  createEvent,
  subjectFor,
  writeOutbox,
  type EventBus,
  type EventEnvelope,
} from '@lavin/events';
import { kekFromBytes } from '@lavin/settings';
import {
  disableRyukOnWindows,
  freePort,
  startGreenMail,
  startLavinDatabase,
  startOnFreePorts,
  type LavinDatabase,
  type StartedGreenMail,
} from '@lavin/test-kit';
import pg from 'pg';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from './config.ts';
import {
  migrateAndSeedMatrix,
  seedTenant,
  startFakeBale,
  SUPERVISORS,
  type FakeBale,
  type Seeded,
} from './test-support/notify.ts';
import { startWorker, type Worker } from './worker.ts';

disableRyukOnWindows();
const NATS_IMAGE =
  'nats:2.10.29-alpine@sha256:b83efabe3e7def1e0a4a31ec6e078999bb17c80363f881df35edc70fcb6bb927';
const FROM = 'notify@lavin.test';
const FIRST = 'first@lavin.test';
const SECOND = 'second@lavin.test';
const natsPassword = randomBytes(16).toString('hex');
const kekBytes = randomBytes(32);
let database: LavinDatabase;
let mail: StartedGreenMail;
let nats: StartedTestContainer;
let pool: pg.Pool;
let bus: EventBus;
let bale: FakeBale;
let seeded: Seeded;
let worker: Worker | undefined;
let kekDir: string;
let delivered: EventEnvelope | undefined;

async function startNats() {
  return startOnFreePorts(async () =>
    new GenericContainer(NATS_IMAGE)
      .withCommand(['-js', '--user', 'lavin', '--pass', natsPassword])
      .withExposedPorts({ container: 4222, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/Server is ready/))
      .start(),
  );
}

beforeAll(async () => {
  [database, mail, nats, bale] = await Promise.all([
    startLavinDatabase(),
    startGreenMail([FROM, FIRST, SECOND]),
    startNats(),
    startFakeBale(),
  ]);
  await migrateAndSeedMatrix(database.migrator);
  pool = new pg.Pool({ ...database.app, max: 6 });
  const kek = kekFromBytes(kekBytes);
  seeded = await seedTenant({ pool, kek, mail }, { from: FROM, first: FIRST, second: SECOND });
  kekDir = await mkdtemp(join(tmpdir(), 'lavin-kek-'));
  await writeFile(join(kekDir, 'lavin.kek'), kekBytes.toString('base64'));
  const servers = `${nats.getHost()}:${nats.getMappedPort(4222)}`;
  bus = await connectEventBus({ servers, user: 'lavin', pass: natsPassword });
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
    WORKER_HEALTH_PORT: '0',
  };
  worker = await startWorker(loadConfig(env), () => undefined);
}, 600_000);

afterAll(async () => {
  await worker?.stop();
  await bus?.connection.drain();
  await pool?.end();
  await bale?.close();
  await Promise.all([database?.container.stop(), mail?.stop(), nats?.stop()]);
  if (kekDir) await rm(kekDir, { recursive: true, force: true });
}, 120_000);

async function waitFor(check: () => Promise<boolean>, timeoutMs: number) {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline;) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('condition not reached in time');
}

const count = async (sql: string, values: unknown[]) =>
  Number((await pool.query<{ n: string }>(sql, values)).rows[0]?.n ?? 0);

function escalation(caseId: string): EventEnvelope {
  return createEvent({
    tenant_id: seeded.tenant,
    event_type: 'notification.requested.v1',
    schema_version: 1,
    aggregate_type: 'case',
    aggregate_id: caseId,
    aggregate_version: 1,
    correlation_id: randomUUID(),
    actor: { type: 'system', id: 'support-sla' },
    payload: {
      to_group: SUPERVISORS,
      case_id: caseId,
      reason: 'sla_breach',
      template: 'case.escalated',
    },
  });
}

/** Receipt history of the Bale account's outbound messages, oldest first. */
async function baleReceipts() {
  const { rows } = await pool.query<{ status: string }>(
    `SELECT r.status FROM chnl.delivery_receipt r JOIN chnl.message m ON m.id = r.message_id
      WHERE m.account_id = $1 ORDER BY r.id`,
    [seeded.baleAccount],
  );
  return rows.map((row) => row.status);
}

describe('escalation notifications (T-122)', () => {
  it('one escalation delivered twice → one notification per channel; Bale retries alone', async () => {
    const caseId = randomUUID();
    const event = escalation(caseId);
    delivered = event;
    const client = await pool.connect();
    try {
      await writeOutbox(client, event); // relayed by the worker
    } finally {
      client.release();
    }
    // The same event again, bypassing JetStream's msg-id dedupe: only the consumer inbox stops it.
    await bus.js.publish(subjectFor(event.event_type), JSON.stringify(event));

    // Bale is down: email reaches both supervisors and in-app rows exist meanwhile.
    await waitFor(
      async () =>
        (await mail.inbox(FIRST)).length === 1 &&
        (await mail.inbox(SECOND)).length === 1 &&
        bale.calls.length >= 1,
      60_000,
    );
    expect(bale.calls.some((call) => call.ok)).toBe(false);
    expect(await baleReceipts()).toContain('failed');
    bale.down = false;
    await waitFor(async () => (await baleReceipts()).includes('sent'), 60_000);

    const perChannel = await pool.query<{ user_id: string; channel: string; n: number }>(
      `SELECT user_id, channel, count(*)::int AS n FROM chnl.notification
        WHERE request_event_id = $1 GROUP BY user_id, channel ORDER BY channel`,
      [event.event_id],
    );
    const of = (userId: string) =>
      perChannel.rows
        .filter((row) => row.user_id === userId)
        .map((row) => `${row.channel}:${row.n}`);
    expect(of(seeded.first.id).sort()).toEqual(['bale:1', 'email:1', 'in_app:1']);
    expect(of(seeded.second.id).sort()).toEqual(['email:1', 'in_app:1']); // Bale off by default
    expect(of(seeded.outsider)).toEqual([]);
    expect(
      await count(
        "SELECT count(*) AS n FROM evnt.outbox WHERE event_type = 'message.send.requested.v1' AND causation_id = $1",
        [event.event_id],
      ),
    ).toBe(3);

    const [firstMail] = await mail.inbox(FIRST);
    expect(firstMail?.subject).toBe('ارجاع پرونده به سرپرست');
    const mailed = await pool.query<{ body: string }>(
      `SELECT m.body FROM chnl.message m JOIN chnl.conversation c ON c.id = m.conversation_id
        WHERE m.account_id = $1 AND c.external_chat_id = $2`,
      [seeded.emailAccount, FIRST],
    );
    expect(mailed.rows).toHaveLength(1);
    expect(mailed.rows[0]?.body).toContain(caseId);
    const sent = bale.calls.filter((call) => call.ok);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.chatId).toBe('1001');
    expect(sent[0]?.text).toContain(caseId);
    const receipts = await baleReceipts();
    expect(receipts[0]).toBe('queued');
    expect(receipts.at(-1)).toBe('sent');
    expect(receipts.filter((status) => status === 'failed').length).toBe(bale.calls.length - 1);
  });

  it('a later duplicate changes nothing', async () => {
    if (!delivered) throw new Error('first test did not run');
    const before = {
      notifications: await count('SELECT count(*) AS n FROM chnl.notification', []),
      bale: bale.calls.length,
    };
    await bus.js.publish(subjectFor(delivered.event_type), JSON.stringify(delivered));
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(await count('SELECT count(*) AS n FROM chnl.notification', [])).toBe(
      before.notifications,
    );
    expect(bale.calls.length).toBe(before.bale);
    expect((await mail.inbox(SECOND)).length).toBe(1);
  });
});
