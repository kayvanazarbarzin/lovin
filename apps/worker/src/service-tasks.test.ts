import { randomUUID } from 'node:crypto';
import { JobNotReady, type ExternalJob, type ExternalWorkerClient } from '@lavin/workflow-facade';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from './config.ts';
import type { CoreApi, CoreRequest } from './core-api.ts';
import { startExternalJobs } from './external-jobs.ts';
import { leadHandlers } from './handlers.ts';
import { createHealth } from './health.ts';

const job = (variables: Record<string, unknown>, retries = 3): ExternalJob => ({
  id: randomUUID(),
  processInstanceId: randomUUID(),
  elementId: 'assign',
  retries,
  variables,
});

function fakeClient(jobs: ExternalJob[]) {
  const complete = vi.fn(async () => undefined);
  const fail = vi.fn(async () => undefined);
  const acquire = vi.fn(async () => jobs.splice(0));
  const client = { acquire, complete, fail } as unknown as ExternalWorkerClient;
  return { client, acquire, complete, fail };
}

async function runOnce(
  jobs: ExternalJob[],
  handler: () => Promise<Record<string, unknown>>,
  lockDurations?: Record<string, string>,
) {
  const fake = fakeClient(jobs);
  const worker = {
    client: fake.client,
    workerId: 'w1',
    handlers: { topic: handler },
    pollMs: 60_000,
    ...(lockDurations ? { lockDurations } : {}),
  };
  const [loop] = startExternalJobs(
    worker,
    createHealth(() => undefined),
  );
  await new Promise((resolve) => setTimeout(resolve, 30));
  await loop?.stop();
  return fake;
}

describe('external worker jobs', () => {
  it('completes a job with the handler variables', async () => {
    const work = job({});
    const { complete, fail } = await runOnce([work], async () => ({ done: true }));
    expect(complete).toHaveBeenCalledWith(work.id, 'w1', { done: true });
    expect(fail).not.toHaveBeenCalled();
  });

  it('fails with one retry less; the last failure leaves zero retries (dead letter)', async () => {
    const [first, last] = [job({}, 3), job({}, 1)];
    const { fail } = await runOnce([first, last], async () => {
      throw new Error('Core API GET /leads/x → 404');
    });
    const failure = {
      workerId: 'w1',
      message: 'Core API GET /leads/x → 404',
    };
    expect(fail).toHaveBeenCalledWith(first.id, { ...failure, retries: 2 });
    expect(fail).toHaveBeenCalledWith(last.id, { ...failure, retries: 0 });
  });

  it('leaves a job that is not ready locked (neither completed nor failed), with its topic lock', async () => {
    const { acquire, complete, fail } = await runOnce(
      [job({})],
      async () => {
        throw new JobNotReady('eval run is running');
      },
      { topic: 'PT1M' },
    );
    expect(acquire).toHaveBeenCalledWith(expect.objectContaining({ lockDuration: 'PT1M' }));
    expect(complete).not.toHaveBeenCalled();
    expect(fail).not.toHaveBeenCalled();
  });
});

describe('lead handlers', () => {
  const leadId = randomUUID();
  const ownerId = randomUUID();
  const calls: CoreRequest[] = [];
  const api = (async (request: CoreRequest) => {
    calls.push(request);
    return { version: 7 };
  }) as CoreApi;
  const handlers = leadHandlers(api);

  it('assigns with If-Match of the current version', async () => {
    expect(await handlers['lead.assign']?.(job({ leadId, ownerId }))).toEqual({
      assignedTo: ownerId,
    });
    expect(calls.at(-1)).toMatchObject({
      method: 'PATCH',
      path: `/leads/${leadId}`,
      body: { owner_id: ownerId },
      headers: { 'if-match': '"7"' },
    });
  });

  it('records qualified/disqualified and refuses bad variables', async () => {
    expect(await handlers['lead.status']?.(job({ leadId, qualified: true }))).toEqual({
      leadStatus: 'qualified',
    });
    expect(await handlers['lead.status']?.(job({ leadId, qualified: false }))).toEqual({
      leadStatus: 'disqualified',
    });
    await expect(handlers['lead.assign']?.(job({ leadId: 'x', ownerId }))).rejects.toThrow(
      'leadId must be a UUID',
    );
  });
});

describe('service task config', () => {
  const base = {
    LAVIN_APP_DB_PASSWORD: 'a',
    NATS_PASSWORD: 'b',
    LAVIN_TENANT_ID: '7d4c2a3e-0b1f-4c8e-9a6d-2f5e8b1c3a90',
  };

  it('is off without CORE_API_URL and needs the secret and Flowable REST with it', () => {
    expect(loadConfig(base).serviceTasks).toBeNull();
    expect(() => loadConfig({ ...base, CORE_API_URL: 'http://api:3001' })).toThrow(
      /KEYCLOAK_WORKER_CLIENT_SECRET, FLOWABLE_REST_URL/,
    );
    const config = loadConfig({
      ...base,
      CORE_API_URL: 'http://api:3001',
      KEYCLOAK_WORKER_CLIENT_SECRET: 's',
      FLOWABLE_REST_URL: 'http://flowable:8080/flowable-rest',
      FLOWABLE_REST_PASSWORD: 'p',
    });
    expect(config.serviceTasks?.tokenUrl).toBe(
      'http://localhost:8080/realms/lavin/protocol/openid-connect/token',
    );
  });
});
