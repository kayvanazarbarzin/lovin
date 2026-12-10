// @integration — T-413: the backup agent from its image beside a PostgreSQL that archives WAL through
// the spool (same flags and named volumes as the compose services), SeaweedFS as the object store.
// Backups run on schedule (full, then incremental, full every second), cannot be read without the
// backup key, WAL reaches the repository well within 15 minutes under writes, and retention removes
// only the expired sets.
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { parseMatrix, seedMatrix } from '@lavin/authz';
import { objectStore } from '@lavin/files';
import {
  BACKUP_RETENTION_KEY,
  BACKUP_SCHEDULE_KEY,
  BACKUP_TARGET_KEY,
  CATALOG,
  syncDefinitions,
} from '@lavin/settings';
import {
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  startSeaweed,
  withClient,
  type LavinDatabase,
  type StartedSeaweed,
} from '@lavin/test-kit';
import pg from 'pg';
import {
  GenericContainer,
  Network,
  type StartedNetwork,
  type StartedTestContainer,
} from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';

disableRyukOnWindows();
const ROOT = resolve(import.meta.dirname, '../../..');
const docker = promisify(execFile);
const suffix = randomBytes(4).toString('hex');
const VOLUME = {
  data: `lavin-t413-data-${suffix}`,
  run: `lavin-t413-run-${suffix}`,
  repo: `lavin-t413-repo-${suffix}`,
};
const KEY = randomBytes(36).toString('base64');
const MARKER = `lavin-marker-${randomUUID()}`;
const TARGET = 'test';
// The compose service `postgres`: WAL goes to the spool, a segment is closed at least every 5 min.
const SERVER_FLAGS = [
  'postgres',
  ...['-c', 'archive_mode=on'],
  ...['-c', 'archive_command=sh /etc/lavin/pgbackrest-spool.sh %p %f'],
  ...['-c', 'archive_timeout=300'],
];

let network: StartedNetwork;
let database: LavinDatabase;
let superuser: pg.Pool;
let pool: pg.Pool;
let seaweed: StartedSeaweed;
let agent: StartedTestContainer;
let writer: NodeJS.Timeout;
const agentLog: string[] = [];

function startPostgres() {
  return startLavinDatabase((container) =>
    container
      // pgBackRest connects through the socket as `postgres`, the compose superuser.
      .withUsername('postgres')
      .withNetwork(network)
      .withNetworkAliases('postgres')
      .withCommand(SERVER_FLAGS)
      .withCopyFilesToContainer([
        {
          source: resolve(ROOT, 'infra/compose/postgres/pgbackrest-spool.sh'),
          target: '/etc/lavin/pgbackrest-spool.sh',
        },
      ])
      .withBindMounts([
        { source: VOLUME.data, target: '/var/lib/postgresql/data' },
        { source: VOLUME.run, target: '/var/run/postgresql' },
      ]),
  );
}

// A global setting has no tenant; the agent reads the active value on every tick.
const setGlobal = (key: string, value: unknown) =>
  pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ($1, NULL, 'prod', $2, 1, 'active', $3)`,
    [key, JSON.stringify(value), randomUUID()],
  );
const changeGlobal = (key: string, value: unknown) =>
  pool.query(
    `UPDATE conf.value SET value = $2 WHERE key = $1 AND tenant_id IS NULL AND status = 'active'`,
    [key, JSON.stringify(value)],
  );

async function seed() {
  const matrix = parseMatrix(
    await readFile(resolve(ROOT, 'docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix); // setting definitions name their required permission
  });
  pool = new pg.Pool({ ...database.app, max: 4 });
  await syncDefinitions(pool, CATALOG);
  await setGlobal(BACKUP_SCHEDULE_KEY, { enabled: true, interval_minutes: 1, full_every: 2 });
  await setGlobal(BACKUP_RETENTION_KEY, { full_backups: 2, file_snapshots: 2 });
  await setGlobal(BACKUP_TARGET_KEY, TARGET);
  const lavin = database.container.getConnectionUri().replace(/\/[^/]+$/, '/lavin');
  superuser = new pg.Pool({ connectionString: lavin, max: 2 });
  await superuser.query('CREATE TABLE public.backup_marker (note text NOT NULL)');
  const store = objectStore({ ...seaweed, bucket: 'lavin' });
  await store.ensureBucket();
  await store.put('marker.txt', Buffer.from(MARKER), 'text/plain');
}

async function startAgent() {
  const image = await GenericContainer.fromDockerfile(
    ROOT,
    'infra/compose/backup/Dockerfile',
  ).build('lavin-backup:test', { deleteOnExit: false });
  return image
    .withNetwork(network)
    .withExtraHosts([{ host: 'host.docker.internal', ipAddress: 'host-gateway' }])
    .withEnvironment({
      POSTGRES_HOST: 'postgres',
      LAVIN_APP_DB_PASSWORD: String(database.app.password),
      LAVIN_TENANT_ID: randomUUID(),
      S3_ENDPOINT: `http://host.docker.internal:${new URL(seaweed.endpoint).port}`,
      S3_BUCKET: 'lavin',
      S3_ACCESS_KEY: seaweed.accessKeyId,
      S3_SECRET_KEY: seaweed.secretAccessKey,
      BACKUP_POLL_MS: '2000',
      BACKUP_PUSH_MS: '1000',
    })
    .withBindMounts([
      { source: VOLUME.data, target: '/var/lib/postgresql/data', mode: 'ro' },
      { source: VOLUME.run, target: '/var/run/postgresql' },
      { source: VOLUME.repo, target: '/backups' },
    ])
    .withCopyContentToContainer([
      { content: `${KEY}\n`, target: '/run/secrets/backup_key', mode: 0o444 },
    ])
    .withLogConsumer((stream) => stream.on('data', (line) => agentLog.push(String(line))))
    .start();
}

beforeAll(async () => {
  network = await new Network().start();
  seaweed = await startSeaweed();
  database = await startPostgres();
  await seed();
  writer = setInterval(() => {
    superuser
      .query('INSERT INTO public.backup_marker VALUES ($1)', [MARKER])
      .catch(() => undefined);
  }, 1_000);
  agent = await startAgent();
}, 1_200_000);

afterAll(async () => {
  clearInterval(writer);
  await agent?.stop();
  await Promise.all([pool?.end(), superuser?.end()]);
  await database?.container.stop();
  await seaweed?.stop();
  await network?.stop();
  await docker('docker', ['volume', 'rm', VOLUME.data, VOLUME.run, VOLUME.repo]).catch(
    () => undefined,
  );
}, 300_000);

interface Run {
  kind: 'database' | 'files';
  backup_type: string;
  status: string;
  label: string | null;
  started_at: Date;
  error: string | null;
}
const runs = async (kind: Run['kind']) =>
  (
    await pool.query<Run>(
      `SELECT kind, backup_type, status, label, started_at, error FROM logs.backup_run
        WHERE kind = $1 ORDER BY started_at`,
      [kind],
    )
  ).rows;

const pgbackrestEnv = (key: string) => ({
  PGBACKREST_STANZA: 'lavin',
  PGBACKREST_REPO1_PATH: `/backups/${TARGET}/postgres`,
  PGBACKREST_REPO1_CIPHER_TYPE: 'aes-256-cbc',
  PGBACKREST_REPO1_CIPHER_PASS: key,
  PGBACKREST_LOCK_PATH: '/tmp/pgbackrest-test',
  PGBACKREST_LOG_LEVEL_FILE: 'off',
});
interface RepositoryInfo {
  backup?: { label: string }[];
  archive?: { max: string | null }[];
}
/** The repository as `pgbackrest info` reads it with `key`; null when it cannot be read. */
async function repositoryInfo(key: string): Promise<RepositoryInfo | null> {
  const result = await agent.exec(['pgbackrest', 'info', '--output=json'], {
    env: pgbackrestEnv(key),
  });
  if (result.exitCode !== 0) return null;
  // An error status carries pgBackRest's message with raw control characters, which JSON forbids.
  const json = [...result.stdout].map((char) => (char < ' ' ? ' ' : char)).join('');
  const info = (JSON.parse(json) as (RepositoryInfo & { status: { code: number } })[])[0];
  return info && info.status.code === 0 ? info : null;
}
async function snapshots(password: string) {
  const env = {
    RESTIC_REPOSITORY: `/backups/${TARGET}/files`,
    RESTIC_PASSWORD: password,
    RESTIC_CACHE_DIR: '/tmp/restic-test',
  };
  const result = await agent.exec(['restic', 'snapshots', '--json', '--no-lock'], { env });
  return result.exitCode === 0 ? (JSON.parse(result.stdout) as { short_id: string }[]) : null;
}

/** Polls until `done`; an error the agent logs ends the wait at once, with the log. */
async function until(done: () => Promise<boolean>, timeoutMs: number) {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline;) {
    const log = agentLog.join('');
    if (log.includes('backup-agent ')) throw new Error(log.slice(-4000));
    if (await done()) return;
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  throw new Error(`not reached in time\n${agentLog.join('').slice(-4000)}`);
}

describe('T-413 encrypted backups', () => {
  it('backs up on schedule: full, incremental, full every second, a file snapshot after each', async () => {
    const succeeded = async () =>
      (await runs('files')).filter((run) => run.status === 'succeeded').length;
    await until(async () => (await succeeded()) >= 5, 600_000);
    // Freeze the schedule so the repository stops changing for the next checks.
    await changeGlobal(BACKUP_SCHEDULE_KEY, {
      enabled: true,
      interval_minutes: 10_080,
      full_every: 2,
    });
    const database = (await runs('database')).slice(0, 5);
    expect(database.map((run) => run.backup_type)).toEqual([
      'full',
      'incr',
      'full',
      'incr',
      'full',
    ]);
    for (const [index, run] of database.entries()) {
      const previous = database[index - 1];
      if (previous)
        expect(run.started_at.getTime() - previous.started_at.getTime()).toBeGreaterThanOrEqual(
          59_000,
        );
    }
  });

  it('retention keeps only the two newest full sets and the two newest file snapshots', async () => {
    await vi.waitFor(async () => expect((await runs('files')).at(-1)?.status).toBe('succeeded'), {
      timeout: 120_000,
    });
    const database = (await runs('database')).filter((run) => run.status === 'succeeded');
    const fulls = database.filter((run) => run.backup_type === 'full');
    const kept = database.slice(database.indexOf(fulls.at(-2) as Run));
    const info = await repositoryInfo(KEY);
    expect(info?.backup?.map((backup) => backup.label)).toEqual(kept.map((run) => run.label));
    const files = (await runs('files')).filter((run) => run.status === 'succeeded').slice(-2);
    expect((await snapshots(KEY))?.map((snapshot) => snapshot.short_id)).toEqual(
      files.map((run) => run.label),
    );
  });

  it('cannot be read without the backup key; the plain marker is nowhere in the repository', async () => {
    expect((await repositoryInfo(KEY))?.backup?.length).toBeGreaterThan(0);
    expect(await repositoryInfo(randomBytes(36).toString('base64'))).toBeNull();
    expect(await snapshots(randomBytes(36).toString('base64'))).toBeNull();
    // The unencrypted working copy holds the marker (the search works); the repository does not.
    const staging = await agent.exec(['grep', '-rlF', MARKER, '/var/lib/lavin-backup/objects']);
    expect(staging.exitCode).toBe(0);
    const repository = await agent.exec(['grep', '-rlF', MARKER, '/backups']);
    expect(repository.exitCode).toBe(1);
  });

  it('under writes, WAL reaches the repository within 15 minutes (archive_timeout 5 min)', async () => {
    const started = Date.now();
    const { rows } = await superuser.query<{ wal: string }>(
      `INSERT INTO public.backup_marker VALUES ('lag-probe')
       RETURNING pg_walfile_name(pg_current_wal_insert_lsn()) AS wal`,
    );
    const wal = rows[0]?.wal ?? '';
    await vi.waitFor(
      // Segment names of one timeline sort in WAL order.
      async () => expect(((await repositoryInfo(KEY))?.archive?.[0]?.max ?? '') >= wal).toBe(true),
      { timeout: 600_000, interval: 5_000 },
    );
    expect(Date.now() - started).toBeLessThan(15 * 60_000);
  });
});
