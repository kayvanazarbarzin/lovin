// @integration — T-118 on Flowable 7.2: every P0 process deploys from the designer model and runs a
// scripted happy path and a rejection path. BPM-LEAD-01's service tasks run through the external
// worker, which calls the real Core API (Corteza behind it) as service principal `lavin-worker`;
// a failing service task retries and ends as a dead-letter job (incident), not a silent stop.
// BPM-COMPLAINT-01's `sla.due` task runs the worker's SLA handler (T-121).
import { randomUUID } from 'node:crypto';
import { slaDueHandler } from '@lavin/api';
import { workflowFiles } from '@lavin/bpmn';
import type { Running } from '@lavin/events';
import { disableRyukOnWindows, startFlowable, type StartedFlowable } from '@lavin/test-kit';
import { externalWorkerClient, flowableClient, type FlowableClient } from '@lavin/workflow-facade';
import pg from 'pg';
import { Network, type StartedNetwork } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { coreApi } from './core-api.ts';
import { startExternalJobs } from './external-jobs.ts';
import { leadHandlers } from './handlers.ts';
import { createHealth } from './health.ts';
import { migratedDatabase, runProcess, startCoreApi, waitFor } from './test-support/bpm.ts';

disableRyukOnWindows();
let network: StartedNetwork;
let bpm: StartedFlowable;
let database: Awaited<ReturnType<typeof migratedDatabase>>;
let pool: pg.Pool;
let core: Awaited<ReturnType<typeof startCoreApi>>;
let flowable: FlowableClient;
let loops: Running[] = [];

beforeAll(async () => {
  network = await new Network().start();
  [bpm, database] = await Promise.all([startFlowable(network), migratedDatabase()]);
  pool = new pg.Pool({ ...database.app, max: 8 });
  core = await startCoreApi(pool);
  flowable = flowableClient(bpm.rest);
  for (const [path, xml] of await workflowFiles()) {
    const kind = path.endsWith('.dmn') ? 'dmn' : 'bpmn';
    await flowable.deploy(path.replace(/^.*\/|\.(bpmn20\.xml|dmn)$/g, ''), xml, kind);
  }
  const api = coreApi({ baseUrl: core.baseUrl, token: core.serviceToken });
  const worker = {
    client: externalWorkerClient(bpm.rest),
    workerId: 'p0-test-worker',
    handlers: {
      ...leadHandlers(api),
      'sla.due': slaDueHandler({ db: pool, tenantId: core.tenant }),
    },
    pollMs: 200,
  };
  loops = startExternalJobs(
    worker,
    createHealth(() => undefined),
  );
}, 900_000);

afterAll(async () => {
  await Promise.all(loops.map((loop) => loop.stop()));
  await core?.stop();
  await pool?.end();
  await bpm?.data.end();
  await Promise.all([bpm?.stop(), database?.container.stop()]);
  await network?.stop();
}, 120_000);

describe('P0 processes without service tasks', () => {
  it('BPM-QUOTE-01: small discount goes straight to dispatch; a refused approval ends it', async () => {
    const happy = [
      ['draft', {}],
      ['dispatch', {}],
      ['customer_answer', { accepted: true }],
    ] as const;
    expect(
      (
        await runProcess(flowable, { key: 'BPM-QUOTE-01', variables: { discountPercent: 5 } }, [
          ...happy,
        ])
      ).ended,
    ).toEqual(['accepted']);
    const refused = [
      ['draft', {}],
      ['manager_approval', { approved: false }],
    ] as const;
    expect(
      (
        await runProcess(flowable, { key: 'BPM-QUOTE-01', variables: { discountPercent: 30 } }, [
          ...refused,
        ])
      ).ended,
    ).toEqual(['rejected']);
  });

  it('BPM-AI-CHANGE-01: passed eval is released; failed eval is rejected', async () => {
    const steps = [
      ['evaluate', { eval_passed: true }],
      ['owner_approval', { approved: true }],
      ['staged_release', {}],
      ['monitor', { breach: false }],
    ] as const;
    expect(
      (await runProcess(flowable, { key: 'BPM-AI-CHANGE-01', variables: {} }, [...steps])).ended,
    ).toEqual(['released']);
    expect(
      (
        await runProcess(flowable, { key: 'BPM-AI-CHANGE-01', variables: {} }, [
          ['evaluate', { eval_passed: false }],
        ])
      ).ended,
    ).toEqual(['rejected']);
  });

  it('BPM-COMPLAINT-01: not confirmed reopens the case; confirmed closes; rejected ends', async () => {
    const steps = [
      ['handle', { outcome: 'resolved' }],
      ['confirm', { confirmed: false }],
      ['handle', { outcome: 'resolved' }],
      ['confirm', { confirmed: true }],
    ] as const;
    expect(
      (
        await runProcess(flowable, { key: 'BPM-COMPLAINT-01', variables: { severity: 'low' } }, [
          ...steps,
        ])
      ).ended,
    ).toEqual(['closed']);
    expect(
      (
        await runProcess(flowable, { key: 'BPM-COMPLAINT-01', variables: { severity: 'high' } }, [
          ['handle', { outcome: 'rejected' }],
        ])
      ).ended,
    ).toEqual(['rejected']);
  });

  it('BPM-CONTENT-01: rework returns to review; publishing unreviewed content is refused', async () => {
    const steps = [
      ['review', { outcome: 'reviewed' }],
      ['approve', { outcome: 'changes_requested' }],
      ['revise', { outcome: 'resubmitted' }],
      ['review', { outcome: 'reviewed' }],
      ['approve', { outcome: 'approved' }],
      ['schedule', { outcome: 'scheduled' }],
      ['publish', { outcome: 'exported' }],
    ] as const;
    // The rework task is assigned to the writer named at start.
    const variables = { lavinWriterId: 'writer-1' };
    expect(
      (await runProcess(flowable, { key: 'BPM-CONTENT-01', variables }, [...steps])).ended,
    ).toEqual(['exported']);
    const instance = await flowable.start('BPM-CONTENT-01', variables);
    const [task] = await flowable.tasks(instance.id);
    await expect(flowable.complete(task?.id ?? '', { outcome: 'published' })).rejects.toThrow();
    expect((await flowable.tasks(instance.id)).map((open) => open.taskDefinitionKey)).toEqual([
      'review',
    ]);
  });
});

describe('BPM-LEAD-01 with the external worker and the Core API', () => {
  const createLead = async (name: string) => {
    const response = await fetch(`${core.baseUrl}/api/v1/leads`, {
      method: 'POST',
      headers: { ...core.manager.headers, 'content-type': 'application/json' },
      body: JSON.stringify({ full_name: name, phone: '09120000000', source: 'phone' }),
    });
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: string }).id;
  };
  const readLead = async (id: string) =>
    (await (
      await fetch(`${core.baseUrl}/api/v1/leads/${id}`, { headers: core.manager.headers })
    ).json()) as Record<string, unknown>;
  const start = (leadId: string) => ({
    key: 'BPM-LEAD-01',
    variables: { leadId, ownerId: core.agent.id, score: 80, source: 'phone' },
  });

  it('assigns the lead, then records qualified (happy) or disqualified (rejection)', async () => {
    for (const [qualified, status] of [
      [true, 'qualified'],
      [false, 'disqualified'],
    ] as const) {
      const leadId = await createLead(`فرایند ${status}`);
      const { ended } = await runProcess(flowable, start(leadId), [['follow_up', { qualified }]]);
      expect(ended).toEqual([status]);
      expect(await readLead(leadId)).toMatchObject({ owner_id: core.agent.id, status });
    }
  });

  it('a failing service task retries, then becomes a dead-letter incident', async () => {
    const instance = await flowable.start('BPM-LEAD-01', start(randomUUID()).variables);
    const client = externalWorkerClient(bpm.rest);
    const [incident] = await waitFor(async () => {
      const letters = await client.deadLetters(instance.id);
      return letters.length ? letters : undefined;
    });
    expect(incident).toMatchObject({ elementId: 'assign' });
    expect(incident?.exceptionMessage).toMatch(/Core API GET \/leads\/.+ → 404/);
    expect(await flowable.endEvents(instance.id)).toEqual([]);
  });
});
