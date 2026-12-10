// Restore CLI (T-414), in the `restore` container of a fresh project (profile `restore`):
//   node services/backup-agent/src/restore-cli.ts database --target <folder>   (before PostgreSQL starts)
//   node services/backup-agent/src/restore-cli.ts files --target <folder>      (PostgreSQL and the store up)
// <folder> is the source's `ops.backup_target` under the backup root (mounted read-only here). The
// last line is `RESTORE_RESULT <json>`; nothing secret is printed.
import { join } from 'node:path';
import { backupTargetSchema } from '@lavin/settings';
import pg from 'pg';
import { liveFileStore, loadConfig, readBackupKey } from './config.ts';
import { restoreDatabase, restoreFiles } from './restore.ts';

const USAGE = 'usage: restore-cli.ts database|files --target <folder>';

function parseArgs(args: string[]) {
  const [command, flag, target] = args;
  const folder = backupTargetSchema.safeParse(target);
  if ((command !== 'database' && command !== 'files') || flag !== '--target' || !folder.success)
    throw new Error(USAGE);
  return { command, target: folder.data };
}

const config = loadConfig(process.env);
const { command, target } = parseArgs(process.argv.slice(2));
const folder = join(config.root, target);

async function database() {
  const key = await readBackupKey(config.keyFile);
  const { pgData, socketDir } = config;
  return restoreDatabase({ path: join(folder, 'postgres'), key, pgData, socketDir });
}

async function files() {
  const pool = new pg.Pool({ ...config.database, max: 2, connectionTimeoutMillis: 5_000 });
  try {
    return await restoreFiles({
      repo: {
        path: join(folder, 'files'),
        keyFile: config.keyFile,
        cacheDir: join(config.staging, 'restic-cache'),
      },
      folder: join(config.staging, 'restore'),
      objectsPath: join(config.staging, 'objects'),
      store: await (await liveFileStore(config, pool))(),
    });
  } finally {
    await pool.end();
  }
}

const started = Date.now();
const result = command === 'database' ? await database() : await files();
console.log(
  `RESTORE_RESULT ${JSON.stringify({ command, target, ...result, ms: Date.now() - started })}`,
);
