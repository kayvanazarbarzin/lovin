// One-off operator command (profile crm): pnpm crm:setup. Needs a Corteza administrator token in
// CORTEZA_ADMIN_TOKEN for this run only (mint it with the Corteza CLI: `corteza-server auth jwt
// <admin email>`; never store it). Creates the `lavin_crm` namespace and modules, the least-privilege
// service account and its auth client, and stores the client secret in conf.secret_ref. Prints
// the client id for CORTEZA_CLIENT_ID; the secret is never printed.
import {
  cortezaClient,
  CORTEZA_CLIENT_SECRET,
  ensureCrmSchema,
  provisionServiceAccount,
} from '@lavin/crm-adapter';
import { loadKek, storeSecret } from '@lavin/settings';
import pg from 'pg';
import { z } from 'zod';

const env = z
  .object({
    POSTGRES_HOST: z.string().default('127.0.0.1'),
    POSTGRES_PORT: z.coerce.number().int().positive().default(5432),
    LAVIN_APP_DB_PASSWORD: z.string().min(1),
    LAVIN_TENANT_ID: z.uuid(),
    LAVIN_KEK_FILE: z.string().min(1),
    CORTEZA_API_URL: z.url(),
    CORTEZA_ADMIN_TOKEN: z.string().min(1),
    CORTEZA_NAMESPACE: z.string().min(1).default('lavin_crm'),
  })
  .safeParse(process.env);
if (!env.success) {
  const names = env.error.issues.map((issue) => issue.path.join('.')).join(', ');
  throw new Error(`crm:setup needs: ${names}`);
}
const e = env.data;
const admin = cortezaClient({ baseUrl: e.CORTEZA_API_URL, token: () => e.CORTEZA_ADMIN_TOKEN });
await ensureCrmSchema(admin, e.CORTEZA_NAMESPACE);
const { clientId, secret } = await provisionServiceAccount(admin, e.CORTEZA_NAMESPACE);
const pool = new pg.Pool({
  host: e.POSTGRES_HOST,
  port: e.POSTGRES_PORT,
  user: 'lavin_app',
  password: e.LAVIN_APP_DB_PASSWORD,
  database: 'lavin',
});
try {
  const kek = await loadKek(e.LAVIN_KEK_FILE);
  await storeSecret(
    pool,
    kek,
    { tenantId: e.LAVIN_TENANT_ID, name: CORTEZA_CLIENT_SECRET },
    secret,
  );
} finally {
  await pool.end();
}
console.log(`Corteza service account ready. Set CORTEZA_CLIENT_ID=${clientId} in .env`);
