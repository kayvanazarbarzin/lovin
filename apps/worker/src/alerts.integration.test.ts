// @integration — T-412 on real infrastructure: migrated PostgreSQL, NATS JetStream, GreenMail and
// the obs stack (Collector, Prometheus with the Lavin rules, Alertmanager, Perses: the repo's own
// configs and dashboards), with the worker exporting its ops metrics over OTLP and serving
// Alertmanager's webhook. A consumer that stops while events keep coming fires
// LavinConsumerBacklog, mailed in Persian to `ops.alert_contact`; the dashboard shows live data.
// T-413: with backups on and no recent success (a stopped backup agent), LavinBackupStale fires.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectEventBus, consume, createEvent, subjectFor, type EventBus } from '@lavin/events';
import { startTelemetry, stopTelemetry } from '@lavin/observability/sdk';
import { ALERT_CONTACT_KEY, BACKUP_SCHEDULE_KEY, kekFromBytes } from '@lavin/settings';
import {
  disableRyukOnWindows,
  freePort,
  startGreenMail,
  startLavinDatabase,
  startObservability,
  startOnFreePorts,
  type LavinDatabase,
  type StartedGreenMail,
  type StartedObservability,
} from '@lavin/test-kit';
import pg from 'pg';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from './config.ts';
import { migrateAndSeedMatrix, seedTenant } from './test-support/notify.ts';
import { startWorker, type Worker } from './worker.ts';

disableRyukOnWindows();
const NATS_IMAGE =
  'nats:2.10.29-alpine@sha256:b83efabe3e7def1e0a4a31ec6e078999bb17c80363f881df35edc70fcb6bb927';
const FROM = 'notify@lavin.test';
const CONTACT = 'ops@lavin.test';
/** No worker consumer subscribes to it, so only the stopped probe consumer falls behind. */
const PROBE_EVENT = 'ops.alert_probe.v1';
const natsPassword = randomBytes(16).toString('hex');
const token = randomBytes(24).toString('hex');
const kekBytes = randomBytes(32);
let database: LavinDatabase;
let mail: StartedGreenMail;
let nats: StartedTestContainer;
let obs: StartedObservability;
let pool: pg.Pool;
let bus: EventBus;
let worker: Worker | undefined;
let kekDir: string;
let tenant: string;

async function startNats() {
  return startOnFreePorts(async () =>
    new GenericContainer(NATS_IMAGE)
      .withCommand(['-js', '--user', 'lavin', '--pass', natsPassword])
      .withExposedPorts({ container: 4222, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/Server is ready/))
      .start(),
  );
}

async function seed() {
  await migrateAndSeedMatrix(database.migrator);
  pool = new pg.Pool({ ...database.app, max: 6 });
  const addresses = { from: FROM, first: 'first@lavin.test', second: 'second@lavin.test' };
  tenant = (await seedTenant({ pool, kek: kekFromBytes(kekBytes), mail }, addresses)).tenant;
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ($1, NULL, 'prod', $2, 1, 'active', $3)`, // a global setting has no tenant
    [ALERT_CONTACT_KEY, JSON.stringify([CONTACT]), randomUUID()],
  );
  kekDir = await mkdtemp(join(tmpdir(), 'lavin-kek-'));
  await writeFile(join(kekDir, 'lavin.kek'), kekBytes.toString('base64'));
}

beforeAll(async () => {
  const healthPort = await freePort();
  const webhookUrl = `http://host.docker.internal:${healthPort}/alerts`;
  [database, mail, nats, obs] = await Promise.all([
    startLavinDatabase(),
    startGreenMail([FROM, CONTACT]),
    startNats(),
    startObservability({ webhookUrl, token, perses: true }),
  ]);
  await seed();
  bus = await connectEventBus({
    servers: `${nats.getHost()}:${nats.getMappedPort(4222)}`,
    user: 'lavin',
    pass: natsPassword,
  });
  Object.assign(process.env, {
    OTEL_EXPORTER_OTLP_ENDPOINT: obs.otlpEndpoint,
    OTEL_METRIC_EXPORT_INTERVAL: '5000',
    OTEL_TRACES_EXPORTER: 'none',
    OTEL_LOGS_EXPORTER: 'none',
  });
  startTelemetry('lavin-worker');
  const env = {
    POSTGRES_HOST: String(database.app.host),
    POSTGRES_PORT: String(database.app.port),
    LAVIN_APP_DB_PASSWORD: String(database.app.password),
    NATS_HOST: nats.getHost(),
    NATS_PORT: String(nats.getMappedPort(4222)),
    NATS_PASSWORD: natsPassword,
    LAVIN_TENANT_ID: tenant,
    LAVIN_KEK_FILE: join(kekDir, 'lavin.kek'),
    ALERT_WEBHOOK_TOKEN: token,
    // Alertmanager runs in Docker and reaches this process through the host gateway.
    WORKER_HEALTH_HOST: '0.0.0.0',
    WORKER_HEALTH_PORT: String(healthPort),
  };
  worker = await startWorker(loadConfig(env), () => undefined);
}, 600_000);

afterAll(async () => {
  await worker?.stop();
  await stopTelemetry();
  await bus?.connection.drain();
  await pool?.end();
  await Promise.all([database?.container.stop(), mail?.stop(), nats?.stop(), obs?.stop()]);
  if (kekDir) await rm(kekDir, { recursive: true, force: true });
}, 120_000);

async function waitFor<T>(read: () => Promise<T | undefined>, timeoutMs: number): Promise<T> {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline;) {
    const value = await read().catch(() => undefined);
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  throw new Error('condition not reached in time');
}

/** A consumer whose process stopped: its durable stays on the stream and falls behind. */
async function stopProbeConsumer() {
  const probe = await consume({
    bus,
    pool,
    consumer: 'alert-probe',
    eventTypes: [PROBE_EVENT],
    handler: async () => undefined,
  });
  await probe.stop();
}

async function publishProbes(count: number) {
  for (let index = 0; index < count; index++) {
    const event = createEvent({
      tenant_id: tenant,
      event_type: PROBE_EVENT,
      schema_version: 1,
      aggregate_type: 'probe',
      aggregate_id: randomUUID(),
      aggregate_version: 1,
      correlation_id: randomUUID(),
      actor: { type: 'system', id: 'alert-test' },
      payload: {},
    });
    await bus.js.publish(subjectFor(PROBE_EVENT), JSON.stringify(event), { msgID: event.event_id });
  }
}

/** Every `query` of the dashboard's panels. */
function panelQueries(dashboard: unknown): string[] {
  const text = JSON.stringify(dashboard);
  return [...text.matchAll(/"query":("(?:[^"\\]|\\.)*")/g)].map(
    (match) => JSON.parse(match[1] ?? '""') as string,
  );
}

interface PromVector {
  data: { result: { metric: Record<string, string>; value: [number, string] }[] };
}

describe('alerts and dashboards (T-412)', () => {
  it('a stopped consumer fires the backlog alert, mailed in Persian to ops.alert_contact', async () => {
    await stopProbeConsumer();
    const stoppedAt = Date.now();
    await publishProbes(600);
    const subject = 'هشدار لاوین (فعال): پردازش رویدادها عقب افتاده است — ۱ مورد';
    await waitFor(async () => {
      const inbox = await mail.inbox(CONTACT);
      return inbox.some((received) => received.subject === subject) ? true : undefined;
    }, 420_000);
    // Rule window: `for: 2m` + scrape and evaluation (15 s each) + Alertmanager group_wait (30 s).
    expect((Date.now() - stoppedAt) / 60_000).toBeLessThan(5);
    // Nothing else fired meanwhile (the mail text itself is checked in alert-mail.test.ts).
    expect((await mail.inbox(CONTACT)).map((received) => received.subject)).toEqual([subject]);
  }, 480_000);

  it('the provisioned dashboard loads and its queries answer with live data', async () => {
    const dashboard = await waitFor(async () => {
      const response = await fetch(
        `${obs.persesUrl}/api/v1/projects/lavin/dashboards/lavin-overview`,
      );
      return response.ok ? ((await response.json()) as unknown) : undefined;
    }, 120_000);
    const queries = panelQueries(dashboard);
    const run = async (query: string) => {
      const proxy = `${obs.persesUrl}/proxy/globaldatasources/prometheus/api/v1/query`;
      const response = await fetch(`${proxy}?${new URLSearchParams({ query })}`);
      expect(response.status).toBe(200);
      return ((await response.json()) as PromVector).data.result;
    };
    const consumers = await run(queries.find((query) => query.includes('consumer_pending')) ?? '');
    const probe = consumers.find((series) => series.metric['consumer'] === 'alert-probe');
    expect(Number(probe?.value[1])).toBeGreaterThanOrEqual(600);
    const alerts = await run(queries.find((query) => query.includes('ALERTS')) ?? '');
    expect(alerts.map((series) => series.metric['alertname'])).toContain('LavinConsumerBacklog');
  }, 180_000);

  it('backups on with the last success 20 minutes old (agent stopped) fire the backup alert', async () => {
    await pool.query(
      `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id,
                               activated_at)
       VALUES ($1, NULL, 'prod', $2, 1, 'active', $3, now() - interval '1 hour')`,
      [
        BACKUP_SCHEDULE_KEY,
        JSON.stringify({ enabled: true, interval_minutes: 1, full_every: 7 }),
        randomUUID(),
      ],
    );
    await pool.query(
      `INSERT INTO logs.backup_run (kind, backup_type, status, target, started_at, finished_at)
       VALUES ('database', 'full', 'succeeded', 'lavin', now() - interval '21 minutes',
               now() - interval '20 minutes'),
              ('files', 'snapshot', 'succeeded', 'lavin', now() - interval '20 minutes',
               now() - interval '20 minutes')`,
    );
    const enabledAt = Date.now();
    const title = 'هشدار لاوین (فعال): پشتیبان‌گیری موفق تازه‌ای انجام نشده است';
    await waitFor(async () => {
      const inbox = await mail.inbox(CONTACT);
      return inbox.some((received) => received.subject.startsWith(title)) ? true : undefined;
    }, 480_000);
    // `for: 5m` + export (5 s), scrape and evaluation (15 s each) + group_wait (30 s).
    expect((Date.now() - enabledAt) / 60_000).toBeLessThan(7);
    const query = new URLSearchParams({ query: 'lavin_backup_max_age_seconds' });
    const ages = (await (
      await fetch(`${obs.prometheusUrl}/api/v1/query?${query}`)
    ).json()) as PromVector;
    expect(ages.data.result.map((series) => Number(series.value[1]))).toEqual([90]);
  }, 540_000);
});
