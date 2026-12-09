// Entry point. From repo root: `pnpm cti:dev` (reads .env). The gateway is the only process on the
// phone network (ADR-005 §CTI 7); it reads PBX connections from the DB and needs no restart when
// an admin adds, edits or disables one. Errors go to stderr as JSON lines without credentials.
import { liveFileServices, loadFileConfig } from '@lavin/files';
import { loadKek, readFileEndpoints, type Kek } from '@lavin/settings';
import pg from 'pg';
import { startCtiRuntime } from './runtime.ts';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

const pool = new pg.Pool({
  host: process.env['POSTGRES_HOST'] ?? '127.0.0.1',
  port: Number(process.env['POSTGRES_PORT'] ?? 5432),
  user: 'lavin_app',
  password: required('LAVIN_APP_DB_PASSWORD'),
  database: 'lavin',
  max: 5,
});
/** T-218: copies recordings only with the PBX recording folder mounted and an object store (the
 * installation tenant's `files.storage` setting, else S3_* from `.env`; T-349). */
async function recordings(kek: Kek) {
  const directory = process.env['CTI_RECORDINGS_DIR'];
  if (!directory) return undefined;
  const tenantId = process.env['LAVIN_TENANT_ID'];
  const read = tenantId ? () => readFileEndpoints(pool, kek, tenantId) : undefined;
  const boot = loadFileConfig(process.env);
  const files = await liveFileServices({ boot, ...(read ? { read } : {}) });
  if (!files) return undefined;
  await files.store.ensureBucket();
  return { directory, store: files.store };
}

const kek = await loadKek(required('LAVIN_KEK_FILE'));
const runtime = startCtiRuntime({
  pool,
  recordings: await recordings(kek),
  kek,
  pollMs: Number(process.env['CTI_POLL_MS'] ?? 5_000),
  onError: (error, connectionId) =>
    console.error(
      JSON.stringify({
        level: 'error',
        msg: 'cti.error',
        connection_id: connectionId,
        error: error instanceof Error ? error.message : String(error),
      }),
    ),
});
console.info('[cti-gateway] running');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void runtime
      .stop()
      .finally(() => pool.end())
      .then(() => process.exit(0));
  });
}
