// Restore from the encrypted backups (T-414, AT-19) into a fresh environment, run in the `restore`
// container (the backup image: pgBackRest, restic, the same PostgreSQL build). The database: the
// newest base backup plus every archived WAL segment is written into an empty data directory, then
// a private PostgreSQL in this container replays the WAL (the backup key never leaves it) and
// promotes; the database server proper starts on the result. The files: the newest snapshot goes
// into a working folder (objects, realm export, workflows/) and the objects back into the store.
import { spawn } from 'node:child_process';
import { access, chmod, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { listObjects, objectStore, type ObjectStoreConfig } from '@lavin/files';
import pg from 'pg';
import { backups, pgbackrest, pgbackrestEnvironment, type Repository } from './pgbackrest.ts';
import { restic, type FileRepository } from './restic.ts';

/** The private server listens only on this socket, never on the network. */
const SOCKET = '/tmp/lavin-restore';
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function exists(path: string) {
  return access(path).then(
    () => true,
    () => false,
  );
}

interface Replay {
  recovering: boolean;
  replayed_at: Date | null;
}

/** Waits until the server has replayed the archive and promoted; null while it is not ready. */
async function promoted(): Promise<Replay | null> {
  const client = new pg.Client({ host: SOCKET, user: 'postgres', database: 'postgres' });
  try {
    await client.connect();
    const { rows } = await client.query<Replay>(
      'SELECT pg_is_in_recovery() AS recovering, pg_last_xact_replay_timestamp() AS replayed_at',
    );
    const state = rows[0] ?? null;
    // The database server proper has no pgBackRest: it must not look for one.
    if (state && !state.recovering) await client.query('ALTER SYSTEM RESET restore_command');
    return state && !state.recovering ? state : null;
  } catch {
    return null; // starting up or still inconsistent
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Replays the archived WAL with a private server, then shuts it down cleanly. */
async function recover(repo: Repository) {
  await mkdir(SOCKET, { recursive: true });
  const server = spawn(
    'postgres',
    ['-D', repo.pgData, '-c', 'listen_addresses=', '-c', `unix_socket_directories=${SOCKET}`],
    // restore_command (pgBackRest archive-get) reads the repository and key from this environment.
    // WAL archiving stays off here: it is set on the database server's command line only.
    { env: pgbackrestEnvironment(repo), stdio: ['ignore', 'inherit', 'inherit'] },
  );
  let exited = false;
  const done = new Promise<void>((resolve) => server.once('exit', () => resolve()));
  void done.then(() => (exited = true));
  try {
    for (;;) {
      if (exited) throw new Error('PostgreSQL stopped during recovery (see its log above)');
      const state = await promoted();
      if (state) return { replayedAt: state.replayed_at?.toISOString() ?? null };
      await pause(2_000);
    }
  } finally {
    server.kill('SIGINT'); // fast shutdown: a clean checkpoint for the server proper
    await done;
  }
}

/** The newest backup set and all WAL after it into an empty data directory, replayed to the end. */
export async function restoreDatabase(repo: Repository) {
  if (await exists(join(repo.pgData, 'PG_VERSION')))
    throw new Error('the data directory already holds a cluster: restore only into a fresh one');
  const newest = (await backups(repo)).at(-1);
  if (!newest) throw new Error('the repository holds no backup');
  await pgbackrest(repo, ['restore']);
  await chmod(repo.pgData, 0o700);
  return { backup: newest.label, ...(await recover(repo)) };
}

interface Snapshot {
  id: string;
  short_id: string;
  time: string;
}

async function newestSnapshot(repo: FileRepository) {
  const output = await restic(repo, ['snapshots', '--json', '--no-lock', '--tag', 'lavin']);
  const newest = (JSON.parse(output) as Snapshot[]).at(-1);
  if (!newest) throw new Error('the file repository holds no snapshot');
  return newest;
}

/** Puts every mirrored object (file name = URL-encoded key) back into an empty store: a store in
 * use is refused, so newer objects are never overwritten nor deleted ones brought back. */
async function uploadObjects(config: ObjectStoreConfig, dir: string) {
  const store = objectStore(config);
  await store.ensureBucket();
  for await (const object of listObjects(config))
    throw new Error(
      `the store already holds objects (${object.key}): restore files only into an empty one`,
    );
  const names = (await exists(dir)) ? await readdir(dir) : [];
  for (const name of names) {
    // The mirror keeps no media type; downloads name the file through their disposition.
    const body = await readFile(join(dir, name));
    await store.put(decodeURIComponent(name), body, 'application/octet-stream');
  }
  return names.length;
}

export interface FileRestore {
  repo: FileRepository;
  /** Working folder the snapshot is written into (emptied first). */
  folder: string;
  /** Where the agent kept its object mirror, as the snapshot holds it. */
  objectsPath: string;
  store: ObjectStoreConfig | null;
}

/** The newest file snapshot into `folder`, then its objects into the store. */
export async function restoreFiles(input: FileRestore) {
  const snapshot = await newestSnapshot(input.repo);
  await rm(input.folder, { recursive: true, force: true });
  await mkdir(input.folder, { recursive: true });
  await restic(input.repo, ['restore', snapshot.id, '--no-lock', '--target', input.folder]);
  const objects = input.store
    ? await uploadObjects(input.store, join(input.folder, input.objectsPath))
    : 0;
  return { snapshot: snapshot.short_id, taken_at: snapshot.time, objects, folder: input.folder };
}
