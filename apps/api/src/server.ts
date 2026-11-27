// Entry point. From repo root: pnpm api:dev (reads .env).
import { AUTHZ_CHANGED_EVENT, createAuthorizer, onAuthzChanged } from '@lavin/authz';
import { connectEventBus, consume } from '@lavin/events';
import { CATALOG, loadKek, syncDefinitions } from '@lavin/settings';
import { Redis } from 'ioredis';
import pg from 'pg';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { loadConfig } from './config.ts';
import { databaseCheck, natsCheck } from './health.ts';
import { createAuditStore, startAuditVerification } from './modules/audit/index.ts';
import { loginAuthorizer } from './modules/orgs/index.ts';
import { settingsRoutes } from './modules/settings/index.ts';

const config = loadConfig(process.env);
const kek = await loadKek(config.kekFile);
const pool = new pg.Pool({ ...config.database, max: 10, connectionTimeoutMillis: 2_000 });
const bus = await connectEventBus({ ...config.nats, name: 'lavin-api', maxReconnectAttempts: -1 });
// No offline queue: while Valkey is down, decisions come straight from Postgres.
const valkey = new Redis({ ...config.valkey, enableOfflineQueue: false, maxRetriesPerRequest: 1 });
const authorizer = createAuthorizer({
  db: pool,
  cache: valkey,
  onCacheError: (error) => app.log.warn({ err: error }, 'authz cache unavailable'),
});
const authzEvents = await consume({
  bus,
  pool,
  consumer: 'api-authz-cache',
  eventTypes: [AUTHZ_CHANGED_EVENT],
  handler: onAuthzChanged(authorizer),
});
await syncDefinitions(pool, CATALOG);
const audit = createAuditStore(pool);
const app = await buildApp({
  verifyToken: createTokenVerifier(config.oidc),
  authorizer: loginAuthorizer(pool, authorizer),
  audit,
  readiness: { database: databaseCheck(pool), nats: natsCheck(bus.connection) },
  issuer: config.oidc.issuer,
  logger: true,
  modules: [settingsRoutes({ pool, audit, kek, definitions: CATALOG })],
});
const stopVerification = startAuditVerification(pool, app.log);
app.addHook('onClose', async () => {
  await stopVerification();
  await authzEvents.stop();
  await bus.connection.drain();
  valkey.disconnect();
  await pool.end();
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close());
}
await app.listen(config.listen);
