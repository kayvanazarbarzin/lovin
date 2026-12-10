// The backup agent's two loops (T-413). `tick` reads the backup settings, keeps the WAL spool on
// only while backups are enabled, prepares the repositories of the target folder and, when a base
// backup is due, runs it and then a file snapshot; each run is recorded in logs.backup_run. `push`
// moves spooled WAL into the repository every few seconds, also while a base backup waits for it.
import { mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { ObjectStoreConfig } from '@lavin/files';
import { readBackupSettings } from '@lavin/settings';
import type pg from 'pg';
import type { AgentConfig } from './config.ts';
import { archivePush, baseBackup, ensureStanza, type Repository } from './pgbackrest.ts';
import { ensureFileRepository, snapshot, type FileRepository } from './restic.ts';
import { databaseHistory, finishRun, startRun, type RunKind, type RunType } from './runs.ts';
import { dueBackup } from './schedule.ts';
import { disableSpool, enableSpool, pushSpool, spoolDir } from './spool.ts';
import { exportRealm, mirrorObjects } from './staging.ts';

export interface AgentDeps {
  config: AgentConfig;
  pool: pg.Pool;
  /** The backup key (file content), separate from the KEK. */
  key: string;
  /** The object store to back up: the admin's `files.storage`, else `.env`; null when none. */
  files: () => Promise<ObjectStoreConfig | null>;
  log: (job: string, error: unknown) => void;
}

interface Target {
  name: string;
  database: Repository;
  files: FileRepository;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function exists(path: string) {
  return stat(path).then(
    () => true,
    () => false,
  );
}

/** The repositories of one target folder under the backup root, created on first use. */
async function prepare(deps: AgentDeps, name: string): Promise<Target> {
  const { config } = deps;
  const folder = join(config.root, name);
  const database = {
    path: join(folder, 'postgres'),
    key: deps.key,
    pgData: config.pgData,
    socketDir: config.socketDir,
  };
  const files = {
    path: join(folder, 'files'),
    keyFile: config.keyFile,
    cacheDir: join(config.staging, 'restic-cache'),
  };
  await mkdir(database.path, { recursive: true });
  await ensureStanza(database);
  await ensureFileRepository(files);
  return { name, database, files };
}

interface Recorded {
  kind: RunKind;
  type: RunType;
  target: string;
  work: () => Promise<{ label: string; size: number }>;
}

/** Runs `work` as one row of logs.backup_run; true when it succeeded. */
async function recorded(deps: AgentDeps, run: Recorded) {
  const id = await startRun(deps.pool, run);
  try {
    await finishRun(deps.pool, id, { ok: true, ...(await run.work()) });
    return true;
  } catch (error) {
    await finishRun(deps.pool, id, { ok: false, error: message(error) });
    deps.log(`${run.kind}-backup`, error);
    return false;
  }
}

/** Fresh working copies of the objects and the realm, plus the workflows folder. */
async function filePaths(deps: AgentDeps) {
  const { config } = deps;
  const store = await deps.files();
  const objects = join(config.staging, 'objects');
  if (store) await mirrorObjects(store, objects);
  const realm = join(config.staging, 'realm');
  if (config.realm) {
    await mkdir(realm, { recursive: true });
    await exportRealm(config.realm, join(realm, 'realm.json'));
  }
  const present: string[] = [];
  for (const path of [objects, realm, config.workflowsDir])
    if (await exists(path)) present.push(path);
  return present;
}

export function createAgent(deps: AgentDeps) {
  const { pool } = deps;
  const spool = spoolDir(deps.config.socketDir);
  let target: Target | null = null;
  let forceFull = false;

  async function tick() {
    const settings = await readBackupSettings(pool);
    if (!settings.schedule.enabled) return disableSpool(spool);
    if (target?.name !== settings.target) {
      target = await prepare(deps, settings.target);
      forceFull = true;
    }
    if (await enableSpool(spool)) forceFull = true;
    const history = await databaseHistory(pool, target.name);
    const type = dueBackup({ schedule: settings.schedule, history, now: new Date(), forceFull });
    if (!type) return;
    const current = target;
    const keepFull = settings.retention.full_backups;
    const work = () => baseBackup(current.database, { type, keepFull });
    const ok = await recorded(deps, { kind: 'database', type, target: current.name, work });
    if (ok && type === 'full') forceFull = false;
    const keep = settings.retention.file_snapshots;
    await recorded(deps, {
      kind: 'files',
      type: 'snapshot',
      target: current.name,
      work: async () => snapshot(current.files, { paths: await filePaths(deps), keep }),
    });
  }

  async function push() {
    const current = target;
    if (current) await pushSpool(spool, (file) => archivePush(current.database, file));
  }

  return { tick, push };
}
