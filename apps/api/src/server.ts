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
import { ctiRoutes } from './modules/cti/index.ts';
import { escalateOnTimer, startComplaint, supportRoutes } from './modules/support/index.ts';
import { taskProjector, tasksRoutes } from './modules/tasks/index.ts';
import { flowableClient } from '@lavin/workflow-facade';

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
const flowable = config.flowable ? flowableClient(config.flowable) : null;
const engine = flowable ?? {
  complete: () => Promise.reject(new Error('BPM engine not configured (FLOWABLE_REST_URL)')),
};
// Engine events reach evnt.outbox through the workflow-facade relay (worker job, F2).
const sliceConsumers = await Promise.all([
  consume({
    bus,
    pool,
    consumer: 'task-projector',
    eventTypes: ['bpm.task.created.v1'],
    handler: taskProjector({
      lavin_support_complaint: 'support',
      lavin_content_approval: 'content',
    }),
  }),
  consume({
    bus,
    pool,
    consumer: 'support-sla',
    eventTypes: ['bpm.timer.fired.v1'],
    handler: escalateOnTimer(),
  }),
  ...(flowable
    ? [
        consume({
          bus,
          pool,
          consumer: 'support-starter',
          eventTypes: ['case.created.v1'],
          handler: startComplaint(flowable),
        }),
      ]
    : []),
]);
const audit = createAuditStore(pool);
const app = await buildApp({
  verifyToken: createTokenVerifier(config.oidc),
  authorizer: loginAuthorizer(pool, authorizer),
  audit,
  readiness: { database: databaseCheck(pool), nats: natsCheck(bus.connection) },
  issuer: config.oidc.issuer,
  logger: true,
  modules: [
    settingsRoutes({ pool, audit, kek, definitions: CATALOG }),
    tasksRoutes({ pool, audit, engine }),
    supportRoutes({ pool, audit }),
    ctiRoutes({ pool, audit }),
  ],
});
const stopVerification = startAuditVerification(pool, app.log);
app.addHook('onClose', async () => {
  await stopVerification();
  await authzEvents.stop();
  await Promise.all(sliceConsumers.map((running) => running.stop()));
  await bus.connection.drain();
  valkey.disconnect();
  await pool.end();
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close());
}
await app.listen(config.listen);
