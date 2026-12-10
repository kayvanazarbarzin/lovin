// Flowable external worker REST (ADR-002 §7): jobs of `flowable:type="external-worker"` service
// tasks are pulled by apps/worker, run, then completed or failed. A failure with no retries left
// becomes a dead-letter job — an incident an operator sees and can retry — never a silent stop.
import { call, json, variablesOf, type Connection } from './flowable.ts';

export interface ExternalJob {
  id: string;
  processInstanceId: string;
  elementId: string;
  retries: number;
  variables: Record<string, unknown>;
}

interface RawJob {
  id: string;
  processInstanceId: string;
  elementId: string;
  retries: number;
  variables?: { name: string; value: unknown }[];
}

/**
 * Thrown by a handler whose job has to wait (an AI release waits for its eval run, T-407): the
 * worker neither completes nor fails the job, so no retry is spent and Flowable offers it again once
 * its lock runs out (the topic's lock duration is the polling interval).
 */
export class JobNotReady extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JobNotReady';
  }
}

export interface DeadLetter {
  id: string;
  elementId?: string;
  exceptionMessage?: string;
}

const toJob = (raw: RawJob): ExternalJob => ({
  id: raw.id,
  processInstanceId: raw.processInstanceId,
  elementId: raw.elementId,
  retries: raw.retries,
  variables: Object.fromEntries((raw.variables ?? []).map((item) => [item.name, item.value])),
});

export type ExternalWorkerClient = ReturnType<typeof externalWorkerClient>;
type Post = <T>(path: string, body: unknown) => Promise<T>;

async function acquire(
  post: Post,
  input: { topic: string; workerId: string; count: number; lockDuration?: string },
) {
  const raw = await post<RawJob[]>('/acquire/jobs', {
    topic: input.topic,
    workerId: input.workerId,
    numberOfTasks: input.count,
    lockDuration: input.lockDuration ?? 'PT5M',
  });
  return raw.map(toJob);
}

export function externalWorkerClient(options: {
  baseUrl: string;
  username: string;
  password: string;
}) {
  const root = options.baseUrl.replace(/\/$/, '');
  const authorization =
    'Basic ' + Buffer.from(`${options.username}:${options.password}`).toString('base64');
  const jobs: Connection = { base: root + '/external-job-api', authorization };
  const service: Connection = { base: root + '/service', authorization };
  const post: Post = (path, body) => call(jobs, path, json('POST', body));
  const job = (id: string) => `/acquire/jobs/${encodeURIComponent(id)}`;
  const instance = (id: string) => `?processInstanceId=${encodeURIComponent(id)}`;
  return {
    /** Locks up to `count` jobs of one topic for this worker. */
    acquire: (input: Parameters<typeof acquire>[1]) => acquire(post, input),
    complete: (id: string, workerId: string, variables: Record<string, unknown>) =>
      post<unknown>(`${job(id)}/complete`, { workerId, variables: variablesOf(variables) }),
    /**
     * `retries: 0` turns the job into a dead letter (incident). Sent without `retryTimeout`: with
     * one, Flowable 7.2 never offered the job again (T-118); the worker backs off instead.
     */
    fail: (id: string, failure: { workerId: string; message: string; retries: number }) =>
      post<unknown>(`${job(id)}/fail`, {
        workerId: failure.workerId,
        errorMessage: failure.message,
        retries: failure.retries,
      }),
    deadLetters: async (processInstanceId: string) =>
      (
        await call<{ data: DeadLetter[] }>(
          service,
          `/management/deadletter-jobs${instance(processInstanceId)}`,
        )
      ).data,
  };
}
