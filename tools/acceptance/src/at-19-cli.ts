// `pnpm acceptance:at19` (T-414): AT-19 — a full backup restored into a separate environment. The
// source project (`at-19-source.ts`) is seeded, backed up with its own backup key into a volume
// both projects share, written to again and killed. Then a fresh project `lavin-at19-restored`
// gets the database (pgBackRest + WAL replay) before PostgreSQL ever starts, the engines, the files
// (restic → object store) and the API and worker, with the same KEK; the scenario checks SSO, CRM,
// config, the file and the workflow. RTO = restore start → checks passed; RPO = last heartbeat row written
// in the source − newest one restored. Both projects, the volume and the key are removed afterwards
// unless `--keep` is given.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { runSource } from './at-19-source.ts';
import {
  BACKUP_VOLUME,
  ENGINES,
  epochMs,
  KEY_FILE,
  projectEnv,
  RESTORED,
  scenario,
  SERVICES,
  SOURCE,
} from './at-19-stack.ts';
import { TARGET, type Seed } from './at-19-steps.ts';
import { compose, must, type Env } from './compose.ts';

const docker = (args: string[]) => spawnSync('docker', args, { encoding: 'utf8' });
const minutes = (ms: number) => `${(ms / 60_000).toFixed(1)} min`;

async function prepareRepository() {
  docker(['volume', 'rm', '-f', BACKUP_VOLUME]);
  if (docker(['volume', 'create', BACKUP_VOLUME]).status !== 0)
    throw new Error('backup volume not created');
  await mkdir('.secrets', { recursive: true });
  await writeFile(KEY_FILE, `${randomBytes(48).toString('base64')}\n`, { mode: 0o600 });
}

/** `restore database|files --target TARGET` in a one-off container; its RESTORE_RESULT. */
function restore(env: Env, what: 'database' | 'files') {
  const run = compose(env, ['run', '--rm', 'restore', what, '--target', TARGET]);
  const line = run.stdout.split('\n').find((text) => text.startsWith('RESTORE_RESULT '));
  if (run.status !== 0 || !line)
    throw new Error(`${what} restore failed: ${(run.stderr + run.stdout).slice(-2500)}`);
  return JSON.parse(line.slice('RESTORE_RESULT '.length)) as Record<string, unknown>;
}

/**
 * Events the source had relayed to its NATS but no consumer had taken yet were lost with it: the
 * outbox rows of the 15 minutes before the restore point are marked for re-publishing (consumers
 * dedupe through evnt.inbox), before the worker's relay starts.
 */
function replayEvents(env: Env, replayedAt: unknown) {
  const point = typeof replayedAt === 'string' ? new Date(replayedAt) : new Date();
  const since = new Date(point.getTime() - 15 * 60_000).toISOString();
  const cli = ['node', 'packages/events/src/cli.ts', 'outbox', since];
  const run = must(env, 'outbox replay', ['run', '--rm', '--no-deps', 'api', ...cli]);
  const last = run.stdout.trim().split('\n').at(-1) ?? '';
  return `${last} (since ${since})`;
}

function check(env: Env, seed: Seed) {
  const run = scenario(env, 'check', { AT19_SEED: JSON.stringify(seed) });
  for (const line of run.stdout.split('\n'))
    if (line.startsWith('PASS') || line.startsWith('FAIL')) console.log(line);
  if (run.status !== 0 && !run.stdout.includes('AT19_RESULT'))
    console.error(run.stderr.slice(-2000));
  return run.status === 0;
}

async function restoreAndCheck(clientId: string, seed: Seed) {
  const env = projectEnv(RESTORED, { AT12_CORTEZA_CLIENT_ID: clientId });
  must(env, 'previous restored stack removal', ['down', '-v', '--remove-orphans']);
  const started = Date.now();
  const lap = (name: string) => console.log(`  ${name}: +${minutes(Date.now() - started)}`);
  const database = restore(env, 'database');
  lap(`database restored (${JSON.stringify(database)})`);
  must(env, 'engines', ['up', '-d', '--wait', ...ENGINES], true);
  lap('engines up on the restored cluster');
  const files = restore(env, 'files');
  lap(`files restored (${JSON.stringify(files)})`);
  lap(`outbox: ${replayEvents(env, database['replayedAt'])}`);
  must(env, 'services', ['up', '-d', '--wait', ...SERVICES], true);
  lap('API and worker up');
  const passed = check(env, seed);
  const rtoMs = Date.now() - started;
  const newest = epochMs(env, '(SELECT max(at) FROM public.at19_heartbeat)');
  return { env, passed, rtoMs, newest };
}

async function main() {
  await prepareRepository();
  const source = await runSource();
  console.log(`source: backups ${source.backups.join('; ')}`);
  console.log(
    `source: post-backup lead's WAL ${source.wal} in the repository after ${minutes(source.archivedAfterMs)}; killed`,
  );
  if (!keep) must(source.env, 'source removal', ['down', '-v', '--remove-orphans']);
  const result = await restoreAndCheck(source.clientId, source.seed);
  const rpoMs = source.lastWrite - result.newest;
  const rtoOk = result.rtoMs <= 2 * 3_600_000;
  const rpoOk = result.newest > 0 && rpoMs <= 15 * 60_000;
  console.log(
    `${rtoOk ? 'PASS' : 'FAIL'} RTO ${minutes(result.rtoMs)} (restore start in a fresh project → checks passed; target ≤ 2 h)`,
  );
  console.log(
    `${rpoOk ? 'PASS' : 'FAIL'} RPO ${(rpoMs / 1000).toFixed(0)} s (last heartbeat written in the source − newest restored; target ≤ 15 min)`,
  );
  const passed = result.passed && rtoOk && rpoOk;
  console.log(passed ? 'AT-19: PASS' : 'AT-19: FAIL');
  return passed;
}

const keep = process.argv.includes('--keep');
let passed = false;
try {
  passed = await main();
} catch (error) {
  console.error(`AT-19 run stopped: ${(error as Error).message}`);
} finally {
  const restored = projectEnv(RESTORED);
  if (!passed) compose(restored, ['logs', '--tail', '40', ...SERVICES], true);
  if (!keep) {
    compose(restored, ['down', '-v', '--remove-orphans']);
    compose(projectEnv(SOURCE), ['down', '-v', '--remove-orphans']);
    docker(['volume', 'rm', '-f', BACKUP_VOLUME]);
    await rm(KEY_FILE, { force: true });
  }
}
process.exitCode = passed ? 0 : 1;
