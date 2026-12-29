import pg from 'pg';
import { z } from 'zod';
import { keycloakDirectory } from '../../../packages/http/src/index.ts';
import { transaction } from './db.ts';
import { grantVoiceBot } from './modules/cti/index.ts';
import { grantWorker } from './modules/iam/index.ts';
import { installOrganization, syncOrganization } from './modules/orgs/index.ts';

const config = z
  .object({
    KEYCLOAK_PORT: z.coerce.number().int().min(1).max(65535).default(8080),
    KEYCLOAK_ADMIN_USER: z.string().min(1).default('admin'),
    KEYCLOAK_ADMIN_PASSWORD: z.string().min(1),
    LAVIN_TENANT_ID: z.guid(),
    POSTGRES_HOST: z.string().default('127.0.0.1'),
    POSTGRES_PORT: z.coerce.number().int().positive().default(5432),
    LAVIN_APP_DB_PASSWORD: z.string().min(1),
  })
  .parse(process.env);
const command = z.enum(['install', 'sync']).parse(process.argv[2]);
const pool = new pg.Pool({
  host: config.POSTGRES_HOST,
  port: config.POSTGRES_PORT,
  database: 'lavin',
  user: 'lavin_app',
  password: config.LAVIN_APP_DB_PASSWORD,
  connectionTimeoutMillis: 5_000,
});
const directory = keycloakDirectory({
  port: config.KEYCLOAK_PORT,
  username: config.KEYCLOAK_ADMIN_USER,
  password: config.KEYCLOAK_ADMIN_PASSWORD,
});
try {
  if (command === 'install') {
    const created = await installOrganization(pool, directory, config.LAVIN_TENANT_ID);
    console.log(created ? 'Organization installed' : 'Organization already installed');
    // Also on an installed tenant: a newer release may grant a service more (T-559, T-560, T-629).
    await transaction(pool, (tx) => grantVoiceBot(tx, config.LAVIN_TENANT_ID));
    console.log('Voice bot role granted');
    await transaction(pool, (tx) => grantWorker(tx, config.LAVIN_TENANT_ID));
    console.log('Worker role granted');
  } else {
    const changed = await syncOrganization(pool, directory, config.LAVIN_TENANT_ID);
    console.log(`Organization sync: ${changed} changed profile(s)`);
  }
} catch (error) {
  // SQL details and directory responses can contain identity data.
  console.error(
    error instanceof Error && !('detail' in error) && !(error instanceof z.ZodError)
      ? error.message
      : 'Organization operation failed: database or directory record invalid',
  );
  process.exitCode = 1;
} finally {
  await pool.end();
}
