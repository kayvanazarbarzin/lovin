// @integration — T-101 on real engines: migrated Lavin PostgreSQL, NATS JetStream (with auth) and
// Flowable 7.2 with Lavin's outbox listener. The worker first runs as its own process and is
// killed (SIGKILL) in the middle of relaying; a restarted worker must then deliver every engine
// event exactly once at each hop. KPI-03 is measured on the restarted worker.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { contentApproval, toBpmnXml } from '@lavin/bpmn';
import { connectEventBus, STREAM_NAME, type EventBus } from '@lavin/events';
import {
  disableRyukOnWindows,
  freePort,
  MIGRATIONS_DIR,
  startFlowable,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
  type StartedFlowable,
} from '@lavin/test-kit';
import { flowableClient, type FlowableClient } from '@lavin/workflow-facade';
import pg from 'pg';
import { GenericContainer, Network, Wait, type StartedNetwork } from 'testcontainers';
import type { StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { loadConfig } from './config.ts';
import { startWorker, type Worker } from './worker.ts';

disableRyukOnWindows();
const NATS_IMAGE =
  'nats:2.10.29-alpine@sha256:b83efabe3e7def1e0a4a31ec6e078999bb17c80363f881df35edc70fcb6bb927';
const WORKER_MAIN = resolve(import.meta.dirname, 'main.ts');
const tenant = randomUUID();
const team = randomUUID();
const natsPassword = randomBytes(16).toString('hex');
let network: StartedNetwork;
let database: LavinDatabase;
let bpm: StartedFlowable;
let nats: StartedTestContainer;
let pool: pg.Pool;
let bus: EventBus;
let flowable: FlowableClient;
let env: Record<string, string>;
let child: ChildProcess | undefined;
let worker: Worker | undefined;

async function startNats() {
  return new GenericContainer(NATS_IMAGE)
    .withCommand(['-js', '--user', 'lavin', '--pass', natsPassword])
    .withExposedPorts({ container: 4222, host: await freePort() })
    .withWaitStrategy(Wait.forLogMessage(/Server is ready/))
    .start();
}

async function seedContentBoard() {
  const unit = randomUUID();
  const board = randomUUID();
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'worker', 'کارگر')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'برند')", [
    tenant,
    unit,
  ]);
  await pool.query(
    "INSERT INTO orgs.team (tenant_id, id, business_unit_id, name) VALUES ($1, $2, $3, 'برند')",
    [tenant, team, unit],
  );
  await pool.query(
    "INSERT INTO task.board (id, tenant_id, key, name, owner_team) VALUES ($1, $2, 'content', 'برد محتوا', $3)",
    [board, tenant, team],
  );
  await pool.query(
    "INSERT INTO task.board_column (board_id, key, name, position) VALUES ($1, 'awaiting', 'در انتظار تأیید', 0)",
    [board],
  );
}

function workerEnvironment(): Record<string, string> {
  return {
    POSTGRES_HOST: String(database.app.host),
    POSTGRES_PORT: String(database.app.port),
    LAVIN_APP_DB_PASSWORD: String(database.app.password),
    NATS_HOST: nats.getHost(),
    NATS_PORT: String(nats.getMappedPort(4222)),
    NATS_PASSWORD: natsPassword,
    LAVIN_TENANT_ID: tenant,
    FLOWABLE_DB_HOST: bpm.connection.host,
    FLOWABLE_DB_PORT: String(bpm.connection.port),
    FLOWABLE_DB_USER: bpm.connection.user,
    FLOWABLE_DB_PASSWORD: bpm.connection.password,
    FLOWABLE_REST_URL: bpm.rest.baseUrl,
    FLOWABLE_REST_USER: bpm.rest.username,
    FLOWABLE_REST_PASSWORD: bpm.rest.password,
    WORKER_HEALTH_PORT: '0',
  };
}

beforeAll(async () => {
  network = await new Network().start();
  [database, bpm, nats] = await Promise.all([
    startLavinDatabase(),
    startFlowable(network),
    startNats(),
  ]);
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool({ ...database.app, max: 4 });
  await seedContentBoard();
  flowable = flowableClient(bpm.rest);
  await flowable.deploy('content', await toBpmnXml(contentApproval));
  env = workerEnvironment();
  bus = await connectEventBus({
    servers: `${env['NATS_HOST']}:${env['NATS_PORT']}`,
    user: 'lavin',
    pass: natsPassword,
  });
}, 900_000);

afterAll(async () => {
  child?.kill('SIGKILL');
  await worker?.stop();
  await bus?.connection.drain();
  await pool?.end();
  await bpm?.data.end();
  await Promise.all([bpm?.stop(), database?.container.stop(), nats?.stop()]);
  await network?.stop();
}, 120_000);

/** Starts `count` content-approval instances, 10 at a time; each creates one board task. */
async function startInstances(prefix: string, count: number) {
  const keys = Array.from({ length: count }, (_, index) => `${prefix}-${index}`);
  const variables = (key: string) => ({
    lavinTeamId: team,
    lavinRelatedType: 'content',
    lavinRelatedId: key,
  });
  await Promise.all(
    Array.from({ length: 10 }, async () => {
      for (let key = keys.shift(); key; key = keys.shift())
        await flowable.start(contentApproval.key, variables(key), key);
    }),
  );
}

async function waitFor(check: () => Promise<boolean>, timeoutMs: number, everyMs = 100) {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline;) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }
  throw new Error('condition not reached in time');
}

const count = async (db: pg.Pool, sql: string, values: unknown[] = []) =>
  Number((await db.query<{ n: string }>(sql, values)).rows[0]?.n ?? 0);
const relayed = () =>
  count(
    pool,
    "SELECT count(*) AS n FROM evnt.outbox WHERE tenant_id = $1 AND event_type LIKE 'bpm.%'",
    [tenant],
  );
const boardTasks = () =>
  count(pool, 'SELECT count(*) AS n FROM task.task WHERE tenant_id = $1', [tenant]);
const settledEverywhere = async (tasks: number) =>
  (await boardTasks()) === tasks &&
  (await count(bpm.data, 'SELECT count(*) AS n FROM lavin_outbox WHERE relayed_at IS NULL')) ===
    0 &&
  (await count(pool, 'SELECT count(*) AS n FROM evnt.outbox WHERE published_at IS NULL')) === 0;

function spawnWorker() {
  const started = spawn(process.execPath, [WORKER_MAIN], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  started.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  started.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  return { process: started, output: () => output };
}

async function rows<T extends pg.QueryResultRow>(db: pg.Pool, sql: string, values: unknown[] = []) {
  return (await db.query<T>(sql, values)).rows;
}

describe('worker crash and restart (T-101)', () => {
  it('killed mid-batch, restarted: every engine event once at every hop', async () => {
    await startInstances('crash', 300);
    const engineIds = (
      await rows<{ id: string }>(bpm.data, 'SELECT id::text FROM lavin_outbox')
    ).map((row) => row.id);
    expect(engineIds.length).toBe(300); // one bpm.task.created.v1 per instance

    const first = spawnWorker();
    child = first.process;
    await waitFor(async () => (await relayed()) >= 50, 120_000, 10); // inside the first batch of 100
    child.kill('SIGKILL');
    await once(child, 'exit');
    const [atKill, tasksAtKill] = [await relayed(), await boardTasks()];
    console.info(`[T-101] killed at ${atKill}/${engineIds.length} relayed, ${tasksAtKill} tasks`);
    expect(atKill).toBeLessThan(engineIds.length);

    worker = await startWorker(loadConfig(env), () => undefined);
    await waitFor(() => settledEverywhere(300), 120_000);

    const outbox = await rows<{ id: string; n: number }>(
      pool,
      "SELECT id::text, count(*)::int AS n FROM evnt.outbox WHERE tenant_id = $1 AND event_type LIKE 'bpm.%' GROUP BY id",
      [tenant],
    );
    expect(outbox.map((row) => row.id).sort()).toEqual([...engineIds].sort()); // none lost
    expect(outbox.every((row) => row.n === 1)).toBe(true);
    const perTask = await rows<{ n: number }>(
      pool,
      'SELECT count(*)::int AS n FROM task.task WHERE tenant_id = $1 GROUP BY flowable_task_id',
      [tenant],
    );
    expect(perTask).toHaveLength(300);
    expect(perTask.every((row) => row.n === 1)).toBe(true); // no duplicate board task
    const handled = await rows<{ event_id: string }>(
      pool,
      "SELECT event_id::text FROM evnt.inbox WHERE consumer = 'task-projector'",
    );
    expect(handled.map((row) => row.event_id).sort()).toEqual([...engineIds].sort());
    const published = await count(
      pool,
      'SELECT count(*) AS n FROM evnt.outbox WHERE tenant_id = $1',
      [tenant],
    );
    const stream = await bus.manager.streams.info(STREAM_NAME);
    expect(stream.state.messages).toBe(published); // no event published twice
  });

  it('reports its jobs on /health', async () => {
    const response = await fetch(worker?.healthUrl ?? '');
    expect(response.status).toBe(200);
    const body = (await response.json()) as { status: string; jobs: Record<string, unknown> };
    expect(Object.keys(body.jobs).sort()).toEqual(
      [
        'ai-release-starter',
        'analytics-changes',
        'analytics-refresh',
        'attribution-refresh',
        'broadcast-fanout',
        'campaign-review-starter',
        'campaign-run',
        'content-brandguard',
        'content-metrics',
        'content-publish',
        'content-publish-close',
        'content-review-starter',
        'cti-follow-up',
        'engine-relay',
        'experiment-stop',
        'external:ai.release.check',
        'external:ai.release.evaluate',
        'external:ai.release.rollback',
        'external:ai.release.stage',
        'external:campaign.finish',
        'external:campaign.start',
        'external:sla.due',
        'forecast-snapshot',
        'identity-resolver',
        'inbox-router',
        'inbox-sla',
        'knowledge-gate',
        'notify-fanout',
        'nurture-enroll',
        'nurture-runner',
        'outbox-relay',
        'sales-document-workflow',
        'seo-audit',
        'support-closer',
        'support-csat',
        'support-csat-reply',
        'support-sla',
        'support-starter',
        'task-projector',
      ].sort(),
    );
  });

  it('KPI-03: engine event → board task p95 < 5 s over 100 tasks', async () => {
    const before = new Set(
      (await rows<{ id: string }>(pool, 'SELECT flowable_task_id AS id FROM task.task')).map(
        (row) => row.id,
      ),
    );
    await startInstances('kpi', 100);
    await waitFor(() => settledEverywhere(400), 120_000);
    const engineAt = new Map(
      (
        await rows<{ task_id: string; occurred_at: Date }>(
          bpm.data,
          "SELECT task_id, occurred_at FROM lavin_outbox WHERE event_type = 'bpm.task.created.v1'",
        )
      ).map((row) => [row.task_id, row.occurred_at.getTime()]),
    );
    const latencies = (
      await rows<{ id: string; created_at: Date }>(
        pool,
        'SELECT flowable_task_id AS id, created_at FROM task.task WHERE tenant_id = $1',
        [tenant],
      )
    )
      .filter((row) => !before.has(row.id))
      .map((row) => row.created_at.getTime() - (engineAt.get(row.id) ?? Number.NaN))
      .sort((a, b) => a - b);
    expect(latencies).toHaveLength(100);
    const at = (quantile: number) =>
      latencies[Math.ceil(quantile * latencies.length) - 1] ?? Number.NaN;
    console.info(
      `[KPI-03] engine event → board task ms: p50=${at(0.5)} p95=${at(0.95)} max=${at(1)}`,
    );
    expect(at(0.95)).toBeLessThan(5_000);
  });

  it('stops gracefully', async () => {
    const started = Date.now();
    await worker?.stop();
    worker = undefined;
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});
