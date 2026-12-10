// The Flowable external worker (ADR-002 §7): one polling job per topic. A handler error fails the
// Flowable job with one retry less and makes the topic back off (exponential, jittered) before it
// polls again; at zero retries Flowable turns the job into a dead-letter job, an incident an
// operator sees and can retry — never a silent stop. A handler that throws `JobNotReady` leaves the
// job locked: Flowable offers it again when the topic's lock runs out (`lockDurations`, T-407).
import type { Running } from '@lavin/events';
import { JobNotReady, type ExternalJob, type ExternalWorkerClient } from '@lavin/workflow-facade';
import type { JobHandler } from './handlers.ts';
import type { Health } from './health.ts';
import { startLoop } from './loop.ts';

export interface ExternalWorker {
  client: ExternalWorkerClient;
  workerId: string;
  handlers: Record<string, JobHandler>;
  pollMs: number;
  /** ISO-8601 lock per topic (default PT5M); for a waiting topic, how often it is looked at. */
  lockDurations?: Record<string, string>;
}

const BATCH = 10;
const messageOf = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, 500);

/** Runs one job; returns false when the handler failed (the job was failed in Flowable). */
async function runJob(worker: ExternalWorker, job: ExternalJob, handler: JobHandler) {
  try {
    const variables = await handler(job);
    await worker.client.complete(job.id, worker.workerId, variables);
    return true;
  } catch (error) {
    if (error instanceof JobNotReady) return true;
    await worker.client.fail(job.id, {
      workerId: worker.workerId,
      message: messageOf(error),
      retries: Math.max(0, job.retries - 1),
    });
    return false;
  }
}

export function startExternalJobs(worker: ExternalWorker, health: Health): Running[] {
  return Object.entries(worker.handlers).map(([topic, handler]) =>
    startLoop({
      step: async () => {
        const jobs = await worker.client.acquire({
          topic,
          workerId: worker.workerId,
          count: BATCH,
          ...(worker.lockDurations?.[topic] ? { lockDuration: worker.lockDurations[topic] } : {}),
        });
        let failed = 0;
        for (const job of jobs) if (!(await runJob(worker, job, handler))) failed++;
        // Throwing makes the loop back off before this topic polls again (and shows in /health).
        if (failed) throw new Error(`${failed} ${topic} job(s) failed`);
        return jobs.length === BATCH;
      },
      idleMs: worker.pollMs,
      report: health.reporter(`external:${topic}`),
    }),
  );
}
