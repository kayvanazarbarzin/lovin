// Backup agent process (T-413, profile `backup`): `node services/backup-agent/src/main.ts`.
import { readFile } from 'node:fs/promises';
import { loadKek, readFileEndpoints } from '@lavin/settings';
import pg from 'pg';
import { createAgent } from './agent.ts';
import { loadConfig } from './config.ts';
import { abandonRuns } from './runs.ts';

const log = (job: string, error: unknown) =>
  console.error(`backup-agent ${job}: ${error instanceof Error ? error.message : String(error)}`);

const config = loadConfig(process.env);
const key = (await readFile(config.keyFile, 'utf8')).split(/\r?\n/)[0]?.trim() ?? '';
if (key.length < 32) throw new Error('the backup key must be at least 32 characters');
const pool = new pg.Pool({ ...config.database, max: 3, connectionTimeoutMillis: 5_000 });
pool.on('error', (error) => log('database', error));
await abandonRuns(pool);
const kek = config.kekFile ? await loadKek(config.kekFile) : null;
const files = async () => {
  const endpoints = kek ? await readFileEndpoints(pool, kek, config.tenantId) : null;
  return endpoints?.store ?? config.files;
};
const agent = createAgent({ config, pool, key, files, log });

let stopping = false;
const timers = new Set<NodeJS.Timeout>();
const running = new Set<Promise<void>>();
/** Runs `job` every `ms` after the previous run ended; runs never overlap. */
function every(ms: number, name: string, job: () => Promise<unknown>) {
  const next = () => {
    if (stopping) return;
    const run = job().then(
      () => undefined,
      (error: unknown) => log(name, error),
    );
    running.add(run);
    void run.finally(() => {
      running.delete(run);
      const timer = setTimeout(() => timers.delete(timer) && next(), ms);
      timers.add(timer);
    });
  };
  next();
}
every(config.pollMs, 'tick', agent.tick);
every(config.pushMs, 'wal-push', agent.push);

for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.once(signal, () => {
    stopping = true;
    for (const timer of timers) clearTimeout(timer);
    void Promise.all(running).finally(() => pool.end());
  });
