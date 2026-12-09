// Entry point. From repo root: pnpm worker:dev (reads .env). In containers: SIGTERM stops the jobs
// gracefully; a hard kill is safe too (every relay step is retried idempotently, consumers dedupe).
import { readOpsSettings } from '@lavin/settings';
import pg from 'pg';
import { loadConfig, type WorkerConfig } from './config.ts';
import { startWorker } from './worker.ts';
import { startTelemetry, stopTelemetry } from '@lavin/observability/sdk';

/** The admin's `ops.telemetry_endpoint` (T-351), read once: it applies on restart. */
async function telemetryEndpoint(config: WorkerConfig) {
  const client = new pg.Client(config.database);
  await client.connect();
  try {
    return (await readOpsSettings(client)).telemetryEndpoint;
  } finally {
    await client.end();
  }
}

const config = loadConfig(process.env);
startTelemetry('lavin-worker', undefined, await telemetryEndpoint(config));
const worker = await startWorker(config);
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
