// @integration — T-021 / ADR-002: Flowable 7.2 REST + Lavin's outbox listener (image built from
// infra/compose/flowable) in Testcontainers. Option A (Lavin designer → bpmn-moddle XML) deploys,
// creates a user task, fires a timer and its events reach evnt.outbox exactly once. Option B
// (Apache KIE editor output) is deployed unchanged.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { complaintReview, toBpmnXml, type Design } from '@lavin/bpmn';
import {
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startFlowable,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
  type StartedFlowable,
} from '@lavin/test-kit';
import pg from 'pg';
import { Network, type StartedNetwork } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { flowableClient, FlowableError, relayEngineEvents, type FlowableClient } from './index.ts';

disableRyukOnWindows();
const tenant = randomUUID();
let network: StartedNetwork;
let bpm: StartedFlowable;
let lavin: LavinDatabase;
let engineData: pg.Pool;
let lavinPool: pg.Pool;
let flowable: FlowableClient;

async function startEngine() {
  bpm = await startFlowable(network);
  engineData = bpm.data;
  flowable = flowableClient(bpm.rest);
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
  await Promise.all([bpm?.stop(), lavin?.container.stop()]);
  await network?.stop();
}, 120_000);

async function lavinEvents(processInstanceId: string) {
  const { rows } = await lavinPool.query<{ event_type: string }>(
    "SELECT event_type FROM evnt.outbox WHERE payload->>'process_instance_id' = $1 ORDER BY occurred_at",
    [processInstanceId],
  );
  return rows.map((row) => row.event_type);
}

async function cancelled(processInstanceId: string) {
  const { rows } = await lavinPool.query<{ task_id: string; task_key: string }>(
    `SELECT payload->>'task_id' AS task_id, payload->>'task_key' AS task_key FROM evnt.outbox
      WHERE event_type = 'bpm.task.cancelled.v1' AND payload->>'process_instance_id' = $1`,
    [processInstanceId],
  );
  return rows;
}

describe('option A: Lavin designer output on Flowable 7.2', () => {
  it('deploys a version once per id and starts the latest version in its tenant', async () => {
    const processKey = 'BPM-MANAGED-TEST';
    const model = { ...complaintReview, key: processKey };
    const xml = await toBpmnXml(model);
    const initial = { id: randomUUID(), tenantId: tenant, xml };
    const deployment = await flowable.deployVersion(initial);
    expect(await flowable.deployVersion(initial)).toMatchObject({ id: deployment.id });

    const latest = await toBpmnXml({
      ...model,
      nodes: model.nodes.map((node) =>
        node.id === 'review' ? { ...node, name: 'نسخهٔ دوم' } : node,
      ),
    });
    const existing = await flowable.startInTenant(tenant, processKey);
    await flowable.deployVersion({ ...initial, id: randomUUID(), xml: latest });
    const updated = await flowable.startInTenant(tenant, processKey);
    expect((await flowable.tasks(updated.id))[0]).toMatchObject({ name: 'نسخهٔ دوم' });
    expect((await flowable.tasks(existing.id))[0]).toMatchObject({ name: 'بررسی کارشناس' });
    await expect(flowable.startInTenant(randomUUID(), processKey)).rejects.toBeInstanceOf(
      FlowableError,
    );
  });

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

  it('a cancelled instance writes bpm.task.cancelled.v1 for its open task (T-562)', async () => {
    await flowable.deploy('complaint', await toBpmnXml(complaintReview));
    const instance = await flowable.start(complaintReview.key);
    const [task] = await flowable.tasks(instance.id);
    expect(await flowable.cancel(instance.id, 'case_closed')).toBe(true);
    await relayEngineEvents(engineData, lavinPool, tenant);
    expect(await lavinEvents(instance.id)).toEqual(['bpm.task.created.v1', 'bpm.task.cancelled.v1']);
    expect(await cancelled(instance.id)).toEqual([{ task_id: task?.id, task_key: 'review' }]);
  });

  it('an interrupting timer writes bpm.task.cancelled.v1 for the task it ends (T-562)', async () => {
    const interrupting: Design = {
      ...complaintReview,
      key: 'lavin_complaint_interrupting_sla',
      nodes: complaintReview.nodes.map((node) =>
        node.kind === 'timerBoundary' ? { ...node, duration: 'PT2S', cancelActivity: true } : node,
      ),
    };
    await flowable.deploy('complaint-interrupting', await toBpmnXml(interrupting));
    const instance = await flowable.start(interrupting.key);
    const [task] = await flowable.tasks(instance.id);
    await vi.waitFor(
      async () => {
        const keys = (await flowable.tasks(instance.id)).map((open) => open.taskDefinitionKey);
        expect(keys).toEqual(['escalate']);
      },
      { timeout: 90_000, interval: 1_000 },
    );
    await relayEngineEvents(engineData, lavinPool, tenant);
    expect(await cancelled(instance.id)).toEqual([{ task_id: task?.id, task_key: 'review' }]);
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
