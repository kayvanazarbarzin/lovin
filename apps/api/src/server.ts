// Entry point. From repo root: pnpm api:dev (reads .env).
import { connect } from '@nats-io/transport-node';
import pg from 'pg';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { loadConfig } from './config.ts';
import { databaseCheck, natsCheck } from './health.ts';

const config = loadConfig(process.env);
const pool = new pg.Pool({ ...config.database, max: 10, connectionTimeoutMillis: 2_000 });
const nats = await connect({ ...config.nats, name: 'lavin-api', maxReconnectAttempts: -1 });
const app = await buildApp({
  verifyToken: createTokenVerifier(config.oidc),
  readiness: { database: databaseCheck(pool), nats: natsCheck(nats) },
  issuer: config.oidc.issuer,
  logger: true,
});
app.addHook('onClose', async () => {
  await nats.drain();
  await pool.end();
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close());
}
await app.listen(config.listen);
