// @integration — T-021 / ADR-002: Flowable 7.2 REST + Lavin's outbox listener (image built from
// infra/compose/flowable) in Testcontainers. Option A (Lavin designer → bpmn-moddle XML) deploys,
// creates a user task, fires a timer and its events reach evnt.outbox exactly once. Option B
// (Apache KIE editor output) is deployed unchanged.
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { complaintReview, toBpmnXml, type Design } from '@lavin/bpmn';
import {
  disableRyukOnWindows,
  freePort,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import pg from 'pg';
import {
  GenericContainer,
  Network,
  Wait,
  type StartedNetwork,
  type StartedTestContainer,
} from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { flowableClient, FlowableError, relayEngineEvents, type FlowableClient } from './index.ts';

disableRyukOnWindows();
const POSTGRES =
  'pgvector/pgvector:0.8.7-pg16@sha256:484e838076e04939d27d3e176e91c86eea96236126023be8d3059761122e579f';
const tenant = randomUUID();
let network: StartedNetwork;
let engineDb: StartedTestContainer;
let engine: StartedTestContainer;
let lavin: LavinDatabase;
let engineData: pg.Pool;
let lavinPool: pg.Pool;
let flowable: FlowableClient;

async function startEngine() {
  const password = randomBytes(16).toString('hex');
  const restPassword = randomBytes(16).toString('hex');
  const [database] = await Promise.all([
    new GenericContainer(POSTGRES)
      .withNetwork(network)
      .withNetworkAliases('flowable-db')
      .withEnvironment({ POSTGRES_PASSWORD: password, POSTGRES_DB: 'flowable' })
      .withExposedPorts({ container: 5432, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
      .start(),
    GenericContainer.fromDockerfile(
      resolve(import.meta.dirname, '../../../infra/compose/flowable'),
    ).build('lavin-flowable:test', { deleteOnExit: false }),
  ]);
  engineDb = database;
  engine = await new GenericContainer('lavin-flowable:test')
    .withNetwork(network)
    .withEnvironment({
      SPRING_DATASOURCE_URL: 'jdbc:postgresql://flowable-db:5432/flowable',
      SPRING_DATASOURCE_USERNAME: 'postgres',
      SPRING_DATASOURCE_PASSWORD: password,
      SPRING_DATASOURCE_DRIVER_CLASS_NAME: 'org.postgresql.Driver',
      FLOWABLE_REST_APP_ADMIN_USER_ID: 'rest-admin',
      FLOWABLE_REST_APP_ADMIN_PASSWORD: restPassword,
    })
    .withExposedPorts({ container: 8080, host: await freePort() })
    .withWaitStrategy(
      Wait.forHttp('/flowable-rest/service/management/engine', 8080).withBasicCredentials(
        'rest-admin',
        restPassword,
      ),
    )
    .withStartupTimeout(300_000)
    .start();
  engineData = new pg.Pool({
    host: engineDb.getHost(),
    port: engineDb.getMappedPort(5432),
    user: 'postgres',
    password,
    database: 'flowable',
  });
  flowable = flowableClient({
    baseUrl: `http://${engine.getHost()}:${engine.getMappedPort(8080)}/flowable-rest`,
    username: 'rest-admin',
    password: restPassword,
  });
}

beforeAll(async () => {
  network = await new Network().start();
  [lavin] = await Promise.all([startLavinDatabase(), startEngine()]);
  await withClient(lavin.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  lavinPool = new pg.Pool(lavin.app);
  await lavinPool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'bpm', 'BPM')", [
    tenant,
  ]);
}, 900_000);

afterAll(async () => {
  await Promise.all([engineData?.end(), lavinPool?.end()]);
  await Promise.all([engine?.stop(), lavin?.container.stop()]);
  await engineDb?.stop();
  await network?.stop();
}, 120_000);

async function lavinEvents(processInstanceId: string) {
  const { rows } = await lavinPool.query<{ event_type: string }>(
    "SELECT event_type FROM evnt.outbox WHERE payload->>'process_instance_id' = $1 ORDER BY occurred_at",
    [processInstanceId],
  );
  return rows.map((row) => row.event_type);
}

describe('option A: Lavin designer output on Flowable 7.2', () => {
  it('deploys, creates the user task, completes; events reach evnt.outbox once', async () => {
    await flowable.deploy('complaint', await toBpmnXml(complaintReview));
    const instance = await flowable.start(complaintReview.key);
    const [task] = await flowable.tasks(instance.id);
    expect(task).toMatchObject({ taskDefinitionKey: 'review', name: 'بررسی کارشناس' });
    await flowable.complete(task?.id ?? '', { approved: true });
    expect(await relayEngineEvents(engineData, lavinPool, tenant)).toBeGreaterThanOrEqual(3);
    expect(await relayEngineEvents(engineData, lavinPool, tenant)).toBe(0);
    expect(await lavinEvents(instance.id)).toEqual([
      'bpm.task.created.v1',
      'bpm.task.completed.v1',
      'bpm.process.completed.v1',
    ]);
  });

  it('a non-interrupting SLA timer fires and opens the escalation task', async () => {
    const fast: Design = {
      ...complaintReview,
      key: 'lavin_complaint_fast_sla',
      nodes: complaintReview.nodes.map((node) =>
        node.kind === 'timerBoundary' ? { ...node, duration: 'PT2S' } : node,
      ),
    };
    await flowable.deploy('complaint-fast', await toBpmnXml(fast));
    const instance = await flowable.start(fast.key);
    await vi.waitFor(
      async () => {
        const keys = (await flowable.tasks(instance.id))
          .map((task) => task.taskDefinitionKey)
          .sort();
        expect(keys).toEqual(['escalate', 'review']);
      },
      { timeout: 90_000, interval: 1_000 },
    );
    await relayEngineEvents(engineData, lavinPool, tenant);
    expect(await lavinEvents(instance.id)).toEqual([
      'bpm.task.created.v1',
      'bpm.timer.fired.v1',
      'bpm.task.created.v1',
    ]);
  });

  it('the listener is part of the engine transaction: no outbox table, no process instance', async () => {
    await engineData.query('ALTER TABLE lavin_outbox RENAME TO lavin_outbox_off');
    try {
      await expect(flowable.start(complaintReview.key)).rejects.toThrow(FlowableError);
      const { rows } = await engineData.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM act_ru_execution WHERE parent_id_ IS NULL AND proc_def_id_ LIKE 'lavin_complaint_review:%'",
      );
      expect(rows[0]?.n).toBe(0);
    } finally {
      await engineData.query('ALTER TABLE lavin_outbox_off RENAME TO lavin_outbox');
    }
  });
});

describe('option B: Apache KIE editor output on Flowable 7.2 (unchanged)', () => {
  const fixture = (name: string) =>
    readFile(resolve(import.meta.dirname, '../fixtures/kie', name), 'utf8');

  it('sample.bpmn is rejected by Flowable’s BPMN schema validation', async () => {
    await expect(flowable.deploy('kie-sample', await fixture('sample.bpmn'))).rejects.toThrow(
      /ioSpecification/,
    );
  });

  it('hiring.bpmn deploys but cannot start: jBPM Java script tasks', async () => {
    await flowable.deploy('kie-hiring', await fixture('hiring.bpmn'));
    await expect(flowable.start('hiring', { candidate: 'x' })).rejects.toThrow(/scripting engine/);
  });
});
