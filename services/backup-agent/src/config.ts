// Backup agent configuration from the environment (validated at boot; values never logged). The
// agent runs beside PostgreSQL (profile `backup`): it shares the server's data directory (read-only)
// and socket volume, writes under BACKUP_ROOT (a local disk or NAS mounted at install time) and
// reads the backup key from a file separate from the KEK.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadFileConfig, type ObjectStoreConfig } from '@lavin/files';
import { loadKek, readFileEndpoints } from '@lavin/settings';
import type pg from 'pg';
import { z } from 'zod';

const port = z.coerce.number().int().positive();
const envSchema = z.object({
  POSTGRES_HOST: z.string().default('127.0.0.1'),
  POSTGRES_PORT: port.default(5432),
  LAVIN_APP_DB_PASSWORD: z.string().min(1),
  LAVIN_TENANT_ID: z.uuid(),
  // Needed only when the admin's `files.storage` setting (with its secret) replaces `.env` S3_*.
  LAVIN_KEK_FILE: z.string().min(1).optional(),
  BACKUP_KEY_FILE: z.string().min(1).default('/run/secrets/backup_key'),
  BACKUP_ROOT: z.string().startsWith('/').default('/backups'),
  // Unencrypted working copies (object mirror, realm export): keep on the database host.
  BACKUP_STAGING_DIR: z.string().startsWith('/').default('/var/lib/lavin-backup'),
  PGDATA: z.string().startsWith('/').default('/var/lib/postgresql/data'),
  PG_SOCKET_DIR: z.string().startsWith('/').default('/var/run/postgresql'),
  WORKFLOWS_DIR: z.string().default(resolve(import.meta.dirname, '../../../workflows')),
  // Realm export through the Admin API as client lavin-admin-api (T-345); off without its secret.
  OIDC_ISSUER: z.url().optional(),
  KEYCLOAK_PORT: port.default(8080),
  KEYCLOAK_ADMIN_API_CLIENT_SECRET: z.string().min(1).optional(),
  BACKUP_POLL_MS: z.coerce.number().int().min(100).default(30_000),
  BACKUP_PUSH_MS: z.coerce.number().int().min(100).default(5_000),
});

function realm(e: z.infer<typeof envSchema>) {
  if (!e.KEYCLOAK_ADMIN_API_CLIENT_SECRET) return null;
  const issuer = e.OIDC_ISSUER ?? `http://localhost:${e.KEYCLOAK_PORT}/realms/lavin`;
  return { issuer, clientId: 'lavin-admin-api', secret: e.KEYCLOAK_ADMIN_API_CLIENT_SECRET };
}

export function loadConfig(env: NodeJS.ProcessEnv) {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const names = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(`invalid backup agent environment: ${names} (see env.example)`);
  }
  const e = parsed.data;
  return {
    database: {
      host: e.POSTGRES_HOST,
      port: e.POSTGRES_PORT,
      user: 'lavin_app',
      password: e.LAVIN_APP_DB_PASSWORD,
      database: 'lavin',
    },
    tenantId: e.LAVIN_TENANT_ID,
    kekFile: e.LAVIN_KEK_FILE ?? null,
    files: loadFileConfig(env)?.store ?? null,
    keyFile: e.BACKUP_KEY_FILE,
    root: e.BACKUP_ROOT,
    staging: e.BACKUP_STAGING_DIR,
    pgData: e.PGDATA,
    socketDir: e.PG_SOCKET_DIR,
    workflowsDir: e.WORKFLOWS_DIR,
    realm: realm(e),
    pollMs: e.BACKUP_POLL_MS,
    pushMs: e.BACKUP_PUSH_MS,
  };
}

export type AgentConfig = ReturnType<typeof loadConfig>;

/** The backup key: the first line of its file, at least 32 characters. */
export async function readBackupKey(file: string) {
  const key = (await readFile(file, 'utf8')).split(/\r?\n/)[0]?.trim() ?? '';
  if (key.length < 32) throw new Error('the backup key must be at least 32 characters');
  return key;
}

/** The object store as the API uses it: the admin's `files.storage`, else `.env`; null when none. */
export async function liveFileStore(config: AgentConfig, pool: pg.Pool) {
  const kek = config.kekFile ? await loadKek(config.kekFile) : null;
  return async (): Promise<ObjectStoreConfig | null> => {
    const endpoints = kek ? await readFileEndpoints(pool, kek, config.tenantId) : null;
    return endpoints?.store ?? config.files;
  };
}
