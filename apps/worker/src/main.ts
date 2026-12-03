// Entry point. From repo root: pnpm worker:dev (reads .env). In containers: SIGTERM stops the jobs
// gracefully; a hard kill is safe too (every relay step is retried idempotently, consumers dedupe).
import { loadConfig } from './config.ts';
import { startWorker } from './worker.ts';
import { startTelemetry, stopTelemetry } from '@lavin/observability/sdk';

startTelemetry('lavin-worker');
const worker = await startWorker(loadConfig(process.env));
console.info(`[worker] running; health at ${worker.healthUrl}`);

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    if (stopping) return;
    stopping = true;
    worker
      .stop()
      .finally(stopTelemetry)
      .then(
        () => process.exit(0),
        (error: unknown) => {
          console.error('[worker] shutdown failed:', error);
          process.exit(1);
        },
      );
  });
}
