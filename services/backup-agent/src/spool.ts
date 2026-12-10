// The WAL spool (T-413). PostgreSQL's archive_command (infra/compose/postgres/pgbackrest-spool.sh)
// copies each finished WAL segment into `<socket dir>/wal-spool` while `.enabled` exists there;
// the agent pushes the segments into the repository with pgBackRest, oldest first, and deletes each
// one pushed. While backups are off there is no marker and the server recycles its WAL as usual,
// so the first base backup after (re-)enabling must be full.
import { readdir, rm, writeFile } from 'node:fs/promises';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

/** Segments, partial segments, timeline history and backup history files; not `.part` copies. */
const WAL_FILE = /^([0-9A-F]{24}(\.partial|\.[0-9A-F]{8}\.backup)?|[0-9A-F]{8}\.history)$/;
const MARKER = '.enabled';

export const spoolDir = (socketDir: string) => join(socketDir, 'wal-spool');

/** Files waiting in the spool, in WAL order. */
export async function waiting(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((name) => WAL_FILE.test(name)).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** Turns archiving on; true when it was off (WAL since then is missing from the repository). */
export async function enableSpool(dir: string): Promise<boolean> {
  await mkdir(dir, { recursive: true });
  try {
    await writeFile(join(dir, MARKER), '', { flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}

/** Turns archiving off and drops what was waiting: without backups there is nothing to restore. */
export async function disableSpool(dir: string) {
  await rm(join(dir, MARKER), { force: true });
  for (const name of await waiting(dir)) await rm(join(dir, name), { force: true });
}

/** Pushes every waiting file; stops at the first failure so the order is kept. */
export async function pushSpool(dir: string, push: (file: string) => Promise<void>) {
  let pushed = 0;
  for (const name of await waiting(dir)) {
    await push(join(dir, name));
    await rm(join(dir, name));
    pushed++;
  }
  return pushed;
}
