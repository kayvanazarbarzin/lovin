// @integration — T-206 on the worker runtime (migrated PostgreSQL, NATS JetStream, GreenMail): an
// inbound Bale message, an email fetched by the worker's IMAP job and a webchat-shaped message each
// open exactly one conversation with one `inbox.conversation.updated.v1` and a running first-response
// SLA; a replayed `message.received.v1` changes nothing; a message on a closed conversation reopens it.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { receiveUpdate, smtpSender, storeInbound, type EmailAccount } from '@lavin/channel-gateway';
import { connectEventBus, subjectFor, type EventBus, type EventEnvelope } from '@lavin/events';
import { kekFromBytes } from '@lavin/settings';
import {
  disableRyukOnWindows,
  freePort,
  GREENMAIL_PASSWORD,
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
import { migrateAndSeedMatrix, seedTenant, type Seeded } from './test-support/notify.ts';
import { startWorker, type Worker } from './worker.ts';

disableRyukOnWindows();
const NATS_IMAGE =
  'nats:2.10.29-alpine@sha256:b83efabe3e7def1e0a4a31ec6e078999bb17c80363f881df35edc70fcb6bb927';
const FROM = 'inbox@lavin.test';
const CUSTOMER = 'customer@lavin.test';
const natsPassword = randomBytes(16).toString('hex');
const kekBytes = randomBytes(32);
const webchatAccount = randomUUID();
let database: LavinDatabase;
let mail: StartedGreenMail;
let nats: StartedTestContainer;
let pool: pg.Pool;
let bus: EventBus;
let seeded: Seeded;
let worker: Worker | undefined;
let kekDir: string;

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
  [database, mail, nats] = await Promise.all([
    startLavinDatabase(),
    startGreenMail([FROM, CUSTOMER, 'first@lavin.test', 'second@lavin.test']),
    startNats(),
  ]);
  await migrateAndSeedMatrix(database.migrator);
  pool = new pg.Pool({ ...database.app, max: 6 });
  const kek = kekFromBytes(kekBytes);
  const people = { from: FROM, first: 'first@lavin.test', second: 'second@lavin.test' };
  seeded = await seedTenant({ pool, kek, mail }, people);
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, status)
     VALUES ($1, $2, 'webchat', $3, 'وب‌چت', 'active')`,
    [webchatAccount, seeded.tenant, randomBytes(32).toString('base64url')],
  );
  kekDir = await mkdtemp(join(tmpdir(), 'lavin-kek-'));
  await writeFile(join(kekDir, 'lavin.kek'), kekBytes.toString('base64'));
  bus = await connectEventBus({
    servers: `${nats.getHost()}:${nats.getMappedPort(4222)}`,
    user: 'lavin',
    pass: natsPassword,
  });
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
    CHANNEL_IMAP_POLL_MS: '300',
    WORKER_HEALTH_PORT: '0',
  };
  worker = await startWorker(loadConfig(env), () => undefined);
}, 600_000);

afterAll(async () => {
  await worker?.stop();
  await bus?.connection.drain();
  await pool?.end();
  await Promise.all([database?.container.stop(), mail?.stop(), nats?.stop()]);
  if (kekDir) await rm(kekDir, { recursive: true, force: true });
}, 120_000);

async function waitFor(check: () => Promise<boolean>, timeoutMs = 60_000) {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline;) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('condition not reached in time');
}

interface Routed {
  id: string;
  handled_by: string;
  sla_due_at: Date | null;
  opened_at: Date | null;
  changes: string[];
}

/** Conversations of an account with the `change` of each update event, oldest first. */
async function routed(accountId: string): Promise<Routed[]> {
  const { rows } = await pool.query<Routed>(
    `SELECT c.id, c.handled_by, c.sla_due_at, c.opened_at,
            coalesce(array_agg(o.payload->>'change' ORDER BY o.occurred_at)
                       FILTER (WHERE o.id IS NOT NULL), '{}') AS changes
       FROM chnl.conversation c
       LEFT JOIN evnt.outbox o ON o.aggregate_id = c.id
                              AND o.event_type = 'inbox.conversation.updated.v1'
      WHERE c.account_id = $1 GROUP BY c.id`,
    [accountId],
  );
  return rows;
}

const baleUpdate = (messageId: number) => ({
  update_id: messageId,
  message: {
    message_id: messageId,
    date: Math.floor(Date.now() / 1000),
    chat: { id: 5151, type: 'private' },
    from: { id: 5151 },
    text: 'سلام، پیگیری سفارش',
  },
});

const bale = () => ({ id: seeded.baleAccount, tenantId: seeded.tenant, provider: 'bale' as const });

function customerMailbox(): EmailAccount {
  const server = (port: number) => ({
    host: mail.host,
    port,
    secure: false,
    user: CUSTOMER,
    password: GREENMAIL_PASSWORD,
  });
  return {
    id: randomUUID(),
    tenantId: seeded.tenant,
    alias: 'customer',
    settings: {
      from: CUSTOMER,
      auth: { type: 'password' as const },
      smtp: server(mail.smtpPort),
      imap: server(mail.imapPort),
    },
    unsubscribeKey: 'unused',
    capabilities: {},
  };
}

function expectOpened(conversations: Routed[]) {
  expect(conversations).toHaveLength(1);
  expect(conversations[0]?.changes).toEqual(['opened']);
  expect(conversations[0]?.handled_by).toBe('ai');
  expect(conversations[0]?.opened_at).not.toBeNull();
  expect(conversations[0]?.sla_due_at?.getTime()).toBeGreaterThan(Date.now());
}

describe('inbound routing on the worker (T-206)', () => {
  it('Bale, IMAP email and webchat each open one conversation with one update event', async () => {
    await receiveUpdate(pool, bale(), baleUpdate(1));
    const mailText = { subject: 'سفارش ۱۲', text: 'سفارشم نرسیده است.', headers: {} };
    await smtpSender(customerMailbox(), { from: CUSTOMER, to: FROM, ...mailText });
    await storeInbound(
      pool,
      { id: webchatAccount, tenantId: seeded.tenant, provider: 'webchat' },
      {
        chatId: `visitor-${randomUUID()}`,
        externalId: `webchat:${randomUUID()}`,
        senderId: null,
        text: 'سلام از وب‌سایت',
        attachments: [],
        date: Math.floor(Date.now() / 1000),
      },
    );
    const accounts = [seeded.baleAccount, seeded.emailAccount, webchatAccount];
    await waitFor(async () => {
      const all = await Promise.all(accounts.map(routed));
      return all.every((conversations) => conversations[0]?.changes.length === 1);
    });
    for (const account of accounts) expectOpened(await routed(account));
    const [emailConversation] = await routed(seeded.emailAccount);
    const { rows } = await pool.query(
      'SELECT external_chat_id FROM chnl.conversation WHERE id = $1',
      [emailConversation?.id],
    );
    expect(rows[0]).toEqual({ external_chat_id: CUSTOMER });
  });

  it('a replayed message.received changes nothing; a message after closing reopens', async () => {
    const [conversation] = await routed(seeded.baleAccount);
    const { rows } = await pool.query<EventEnvelope>(
      `SELECT id AS event_id, tenant_id, event_type, schema_version, aggregate_type, aggregate_id,
              aggregate_version::int, occurred_at, correlation_id, causation_id, actor, payload
         FROM evnt.outbox WHERE event_type = 'message.received.v1'
          AND payload->>'conversation_id' = $1`,
      [conversation?.id],
    );
    const received = rows[0];
    if (!received) throw new Error('no received event');
    const envelope = { ...received, occurred_at: new Date(received.occurred_at).toISOString() };
    await bus.js.publish(subjectFor(received.event_type), JSON.stringify(envelope));
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect((await routed(seeded.baleAccount))[0]?.changes).toEqual(['opened']);

    await pool.query("UPDATE chnl.conversation SET handled_by = 'closed' WHERE id = $1", [
      conversation?.id,
    ]);
    await receiveUpdate(pool, bale(), baleUpdate(2));
    await waitFor(async () => (await routed(seeded.baleAccount))[0]?.changes.length === 2);
    const [reopened] = await routed(seeded.baleAccount);
    expect(await routed(seeded.baleAccount)).toHaveLength(1);
    expect(reopened?.changes).toEqual(['opened', 'reopened']);
    expect(reopened?.handled_by).toBe('ai');
  });
});
