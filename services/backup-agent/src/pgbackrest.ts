// pgBackRest (MIT) for the PostgreSQL cluster (T-413): one stanza `lavin` covers every database on
// it (lavin, Keycloak, Flowable, Corteza). A repository per target folder, AES-256 with the backup
// key, zstd. It runs in the agent's container, which shares the server's data directory
// (read-only) and socket: base backups read the files, WAL comes through the spool (spool.ts).
// Options go in the child's environment only; the key never appears in arguments or logs.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export interface Repository {
  /** Absolute folder of the repository. */
  path: string;
  key: string;
  pgData: string;
  socketDir: string;
}

/** pgBackRest's options for `repo`, as a child environment (also the restore server's, T-414). */
export function pgbackrestEnvironment(repo: Repository): NodeJS.ProcessEnv {
  return {
    PATH: process.env['PATH'],
    HOME: process.env['HOME'],
    PGBACKREST_STANZA: 'lavin',
    PGBACKREST_PG1_PATH: repo.pgData,
    PGBACKREST_PG1_SOCKET_PATH: repo.socketDir,
    PGBACKREST_REPO1_PATH: repo.path,
    PGBACKREST_REPO1_CIPHER_TYPE: 'aes-256-cbc',
    PGBACKREST_REPO1_CIPHER_PASS: repo.key,
    PGBACKREST_COMPRESS_TYPE: 'zst',
    PGBACKREST_START_FAST: 'y',
    // A base backup waits this long for its last WAL segment to reach the repository.
    PGBACKREST_ARCHIVE_TIMEOUT: '300',
    PGBACKREST_LOCK_PATH: '/tmp/pgbackrest',
    PGBACKREST_LOG_LEVEL_CONSOLE: 'warn',
    PGBACKREST_LOG_LEVEL_FILE: 'off',
  };
}

export async function pgbackrest(repo: Repository, args: string[]) {
  const options = { env: pgbackrestEnvironment(repo), maxBuffer: 16 * 1024 * 1024 };
  return (await run('pgbackrest', args, options)).stdout;
}

/** Creates the stanza in the repository, or checks the existing one matches this cluster. */
export async function ensureStanza(repo: Repository) {
  await pgbackrest(repo, ['stanza-create']);
}

export async function archivePush(repo: Repository, file: string) {
  await pgbackrest(repo, ['archive-push', file]);
}

export interface BaseBackup {
  label: string;
  type: 'full' | 'diff' | 'incr';
  info: { repository: { delta: number } };
}

/** Backups in the repository, oldest first. */
export async function backups(repo: Repository): Promise<BaseBackup[]> {
  const info = JSON.parse(await pgbackrest(repo, ['info', '--output=json'])) as {
    backup?: BaseBackup[];
  }[];
  return info[0]?.backup ?? [];
}

/** A base backup; afterwards pgBackRest expires full sets beyond `keepFull` (with their
 * incrementals and the WAL only they need). Returns the new backup. */
export async function baseBackup(
  repo: Repository,
  input: { type: 'full' | 'incr'; keepFull: number },
) {
  await pgbackrest(repo, [
    'backup',
    `--type=${input.type}`,
    `--repo1-retention-full=${input.keepFull}`,
  ]);
  const newest = (await backups(repo)).at(-1);
  if (!newest) throw new Error('pgBackRest reports no backup after a successful run');
  return { label: newest.label, size: newest.info.repository.delta };
}
