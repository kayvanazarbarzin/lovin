// Entry point: pnpm eval:runner (reads .env). SIGINT/SIGTERM let the current item finish; a hard
// kill is safe too (its lease runs out and the item is redone once).
import { serviceToken } from '@lavin/http';
import pg from 'pg';
import { loadConfig } from './config.ts';
import { startRunner } from './runner.ts';

const config = loadConfig(process.env);
const pool = new pg.Pool({ ...config.database, max: 4 });
const token = serviceToken(config.token);
const runner = startRunner({
  pool,
  api: config.apiUrl ? { url: config.apiUrl, token } : null,
  gateway: { url: config.gatewayUrl, token },
  leaseSeconds: config.leaseSeconds,
  pollMs: config.pollMs,
  onError: (error) => console.error('[eval-service] step failed:', error),
});
console.info('[eval-service] runner started');

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    if (stopping) return;
    stopping = true;
    void runner
      .stop()
      .then(() => pool.end())
      .then(
        () => process.exit(0),
        (error: unknown) => {
          console.error('[eval-service] shutdown failed:', error);
          process.exit(1);
        },
      );
  });
