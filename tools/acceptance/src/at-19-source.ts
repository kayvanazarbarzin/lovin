// The source side of AT-19 (T-414): a fresh stack with the backup agent, seeded, backed up (a full
// PostgreSQL set and a file snapshot), then written to again while a heartbeat row lands every
// second. Once the WAL of the post-backup write has reached the repository and a further while has
// passed, the whole project is killed: what had not reached the archive by then is the data loss
// the restore reports as RPO.
import type { Seed } from './at-19-steps.ts';
import {
  ENGINES,
  epochMs,
  pause,
  projectEnv,
  scenario,
  SCENARIO,
  SERVICES,
  SOURCE,
  sql,
} from './at-19-stack.ts';
import { must, type Env } from './compose.ts';
import { setUpCrm, setUpDatabase } from './stack.ts';

/** Writes after the post-backup lead's WAL is archived, before the kill (the measured loss). */
const LOST_WINDOW_MS = 120_000;

async function startStack() {
  const env = projectEnv(SOURCE);
  must(env, 'previous stack removal', ['down', '-v', '--remove-orphans']);
  must(env, 'image build', ['build', ...SERVICES, 'backup'], true);
  must(env, 'engines', ['up', '-d', '--wait', ...ENGINES], true);
  must(env, 'realm import', ['up', '-d', 'keycloak-config']);
  must(env, 'realm import', ['wait', 'keycloak-config']);
  setUpDatabase(env, SCENARIO);
  const clientId = await setUpCrm(env);
  const running = projectEnv(SOURCE, { AT12_CORTEZA_CLIENT_ID: clientId });
  must(running, 'services', ['up', '-d', '--wait', ...SERVICES], true);
  return { env: running, clientId };
}

function seed(env: Env) {
  const run = scenario(env, 'seed');
  const data = run.line('AT19_SEED') as Seed | null;
  if (!data) throw new Error(`seed failed: ${run.stderr.slice(-1500)}`);
  return data;
}

function startHeartbeat(env: Env) {
  sql(
    env,
    'CREATE TABLE public.at19_heartbeat (at timestamptz NOT NULL DEFAULT clock_timestamp())',
  );
  const insert = "psql -U postgres -d lavin -qc 'INSERT INTO public.at19_heartbeat DEFAULT VALUES'";
  must(env, 'heartbeat', [
    'exec',
    '-d',
    'postgres',
    'sh',
    '-c',
    `while true; do ${insert}; sleep 1; done`,
  ]);
}

/** Until the agent's first full set and file snapshot have succeeded. */
async function backedUp(env: Env) {
  for (const deadline = Date.now() + 20 * 60_000; Date.now() < deadline; await pause(5_000)) {
    const runs = sql(env, 'SELECT kind, backup_type, status, label, error FROM logs.backup_run');
    const rows = runs ? runs.split('\n').map((row) => row.split('|')) : [];
    const failed = rows.find((row) => row[2] === 'failed');
    if (failed) throw new Error(`backup run failed: ${failed.join(' ')}`);
    const done = rows.filter((row) => row[2] === 'succeeded');
    if (done.some((row) => row[0] === 'database') && done.some((row) => row[0] === 'files'))
      return done.map((row) => `${row[0]} ${row[1]} ${row[3]}`);
  }
  throw new Error('no backup within 20 minutes');
}

/** Until WAL segment `wal` was archived by PostgreSQL and pushed out of the spool by the agent. */
async function walInRepository(env: Env, wal: string) {
  for (const deadline = Date.now() + 15 * 60_000; Date.now() < deadline; await pause(5_000)) {
    const archived = sql(env, "SELECT coalesce(last_archived_wal, '') FROM pg_stat_archiver");
    if (archived < wal) continue;
    const spool = must(env, 'spool', [
      'exec',
      '-T',
      'backup',
      'ls',
      '/var/run/postgresql/wal-spool',
    ]);
    if (!spool.stdout.includes(wal)) return archived;
  }
  throw new Error(`WAL ${wal} did not reach the repository within 15 minutes`);
}

export async function runSource() {
  const { env, clientId } = await startStack();
  const data = seed(env);
  startHeartbeat(env);
  must(env, 'backup agent', ['up', '-d', 'backup'], true);
  const backups = await backedUp(env);
  const after = scenario(env, 'after', { AT19_SEED: JSON.stringify(data) });
  const lead = (after.line('AT19_AFTER') as { lead: string } | null)?.lead;
  if (!lead) throw new Error(`post-backup write failed: ${after.stderr.slice(-1500)}`);
  const wal = sql(env, 'SELECT pg_walfile_name(pg_current_wal_insert_lsn())');
  const leadWrittenAt = Date.now();
  const archived = await walInRepository(env, wal);
  const archivedAfterMs = Date.now() - leadWrittenAt;
  await pause(LOST_WINDOW_MS);
  const lastWrite = epochMs(env, '(SELECT max(at) FROM public.at19_heartbeat)');
  must(env, 'disaster (kill)', ['kill']);
  const seeded: Seed = { ...data, leads: [...data.leads, lead] };
  return { env, clientId, seed: seeded, backups, wal: archived, archivedAfterMs, lastWrite };
}
