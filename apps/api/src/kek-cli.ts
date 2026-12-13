// Operator CLI (T-417): pnpm secrets:rotate-kek <new KEK file>
// Re-wraps every secret and sealed recording key from the KEK in LAVIN_KEK_FILE to the new one
// (kek-rotation.ts). Stop the API, worker and gateways before, start them after with
// LAVIN_KEK_FILE pointing at the new file. Prints ids and counts only, never key material.
import { loadKek } from '@lavin/settings';
import pg from 'pg';
import { z } from 'zod';
import { rotateKek } from './kek-rotation.ts';

const config = z
  .object({
    LAVIN_KEK_FILE: z.string().min(1),
    POSTGRES_HOST: z.string().default('127.0.0.1'),
    POSTGRES_PORT: z.coerce.number().int().positive().default(5432),
    LAVIN_APP_DB_PASSWORD: z.string().min(1),
  })
  .parse(process.env);
const target = z
  .string()
  .min(1, 'usage: pnpm secrets:rotate-kek <new KEK file>')
  .parse(process.argv[2]);
const pool = new pg.Pool({
  host: config.POSTGRES_HOST,
  port: config.POSTGRES_PORT,
  database: 'lavin',
  user: 'lavin_app',
  password: config.LAVIN_APP_DB_PASSWORD,
  connectionTimeoutMillis: 5_000,
});
try {
  const [from, to] = await Promise.all([loadKek(config.LAVIN_KEK_FILE), loadKek(target)]);
  const done = await rotateKek(pool, from, to);
  console.log(
    `KEK ${from.id} → ${to.id}: ${done.secrets} secret(s), ${done.recordings} call and ` +
      `${done.meetingRecordings} meeting recording key(s) re-wrapped`,
  );
  console.log('Next: set LAVIN_KEK_FILE to the new file and restart the API, worker and gateways.');
} catch (error) {
  // Messages name KEK ids at most; SQL details are not printed.
  console.error(
    error instanceof Error && !('detail' in error) ? error.message : 'KEK rotation failed',
  );
  process.exitCode = 1;
} finally {
  await pool.end();
}
