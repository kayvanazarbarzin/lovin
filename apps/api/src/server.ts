// Entry point. From repo root: pnpm api:dev (reads .env).
import { AUTHZ_CHANGED_EVENT, createAuthorizer, onAuthzChanged } from '@lavin/authz';
import { connectEventBus, consume } from '@lavin/events';
import {
  advisoryLock,
  clientCredentialsToken,
  cortezaClient,
  cortezaCrm,
  CORTEZA_CLIENT_SECRET,
} from '@lavin/crm-adapter';
import { liveFileServices, loadFileConfig } from '@lavin/files';
import { serviceToken } from '@lavin/http';
import {
  CATALOG,
  isFeatureEnabled,
  loadKek,
  readFileEndpoints,
  readOpsSettings,
  readSecret,
  syncDefinitions,
} from '@lavin/settings';
import { Redis } from 'ioredis';
import pg from 'pg';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { loadConfig } from './config.ts';
import { databaseCheck, natsCheck } from './health.ts';
import { createAuditStore, startAuditVerification } from './modules/audit/index.ts';
import {
  localeRoutes,
  loginAuthorizer,
  organizationRoutes,
  userLocale,
  weekStart,
} from './modules/orgs/index.ts';
import { broadcastRoutes } from './modules/broadcasts/index.ts';
import { channelRoutes } from './modules/channels/index.ts';
import { contentRoutes, REVIEW_CARD, reviewHook } from './modules/content/index.ts';
import {
  CAMPAIGN_CARD,
  campaignHook,
  campaignVisible,
  marketingRoutes,
  segmentContacts,
} from './modules/marketing/index.ts';
import { calendarRoutes } from './modules/calendar/index.ts';
import { evalRoutes, promptActivationGate, startRun } from './modules/eval/index.ts';
import { analyticsRoutes } from './modules/analytics/index.ts';
import { identityRoutes, inboxRoutes } from './modules/inbox/index.ts';
import { iamRoutes, identityService } from './modules/iam/index.ts';
import {
  contextKeys,
  onPluginDisabled,
  PLUGIN_CLIENTS_CONSUMER,
  PLUGIN_DISABLED_EVENT,
  pluginRoutes,
} from './modules/plugins/index.ts';
import { settingsRoutes } from './modules/settings/index.ts';
import {
  applyLogLevel,
  onLogLevelChanged,
  SETTING_CHANGED_EVENT,
  systemRoutes,
} from './modules/system/index.ts';
import { systemComponents } from './system-components.ts';
import {
  createTranslationCache,
  onTranslationsChanged,
  TRANSLATIONS_CHANGED_EVENT,
  translationRoutes,
} from './modules/translations/index.ts';
import { aiRoutes, liveGateway, RELEASE_CARD, releaseHook } from './modules/ai/index.ts';
import { gatewayEmbedder, knowledgeRoutes } from './modules/knowledge/index.ts';
import { crmRoutes } from './modules/crm/index.ts';
import { erpRoutes, quotaRoutes, salesRoutes } from './modules/sales/index.ts';
import { ctiRoutes } from './modules/cti/index.ts';
import { jitsiMinter, meetingRecordingRoutes, meetingRoutes } from './modules/meetings/index.ts';
import { notifyRoutes } from './modules/notify/index.ts';
import { supportRoutes } from './modules/support/index.ts';
import { tasksRoutes } from './modules/tasks/index.ts';
import { workflowRoutes } from './modules/workflows/index.ts';
import { flowableClient } from '@lavin/workflow-facade';

import { startTelemetry, stopTelemetry } from '@lavin/observability/sdk';

const startedAt = new Date();
const config = loadConfig(process.env);
const kek = await loadKek(config.kekFile);
// For admin-defined outbound connectors (settings tests, ad platforms): the KEK and the hosts an
// admin-entered URL may reach on http or private addresses.
const connectors = { kek, internalHosts: config.internalHosts };
const pool = new pg.Pool({ ...config.database, max: 10, connectionTimeoutMillis: 2_000 });
// The admin's `ops.telemetry_endpoint` (T-351) is read once: it applies on restart.
startTelemetry('lavin-api', undefined, (await readOpsSettings(pool)).telemetryEndpoint);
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
// UI text overrides (T-344): this process clears its cache on its own changes; the event covers
// changes made by another API process.
const translations = createTranslationCache(pool);
const translationEvents = await consume({
  bus,
  pool,
  consumer: 'api-translations-cache',
  eventTypes: [TRANSLATIONS_CHANGED_EVENT],
  handler: onTranslationsChanged(translations),
});
await syncDefinitions(pool, CATALOG);
// Identity settings in Keycloak (T-345) as client lavin-admin-api; without it their test fails.
const identity = config.keycloakAdmin
  ? identityService({ pool, kek, ...config.keycloakAdmin })
  : null;
const flowable = config.flowable ? flowableClient(config.flowable) : null;
const engine = flowable ?? {
  complete: () => Promise.reject(new Error('BPM engine not configured (FLOWABLE_REST_URL)')),
};
// Engine-event relays and the slice consumers run in apps/worker (backgroundConsumers).
const crm = config.corteza ? crmRepository(config.corteza) : null;
const audit = createAuditStore(pool);
// AI gateway as client lavin-api-service (T-306); null → /ai/* and /knowledge/search answer 503.
// The active `ai.gateway_url` wins over AI_GATEWAY_URL on every call (T-350).
const aiGateway = config.aiGateway
  ? liveGateway(pool, { url: config.aiGateway.url, token: serviceToken(config.aiGateway) })
  : null;
const fileBoot = loadFileConfig(process.env);
const files = await fileServices();
const app = await buildApp({
  verifyToken: createTokenVerifier(config.oidc),
  authorizer: loginAuthorizer(pool, authorizer),
  audit,
  readiness: { database: databaseCheck(pool), nats: natsCheck(bus.connection) },
  issuer: config.oidc.issuer,
  logger: true,
  resolveLocale: (access) => userLocale(pool, access),
  resolveWeekStart: (access) => weekStart(pool, access.tenantId),
  trustedProxies: config.trustedProxies,
  features: { enabled: (tenantId, key) => isFeatureEnabled(pool, tenantId, key) },
  modules: [
    localeRoutes({ pool, audit }),
    organizationRoutes({ pool, audit }),
    settingsRoutes({
      pool,
      audit,
      ...connectors,
      definitions: CATALOG,
      testActions: identity?.testActions ?? {},
    }),
    systemRoutes({
      pool,
      audit,
      startedAt,
      webUrl: config.webUrl,
      components: systemComponents({
        config,
        pool,
        kek,
        bus,
        valkey,
        flowable,
        files: { services: files, boot: fileBoot },
      }),
    }),
    translationRoutes({ pool, audit, cache: translations }),
    iamRoutes({ pool, audit, directory: identity?.directory ?? null }),
    pluginRoutes({
      pool,
      audit,
      directory: identity?.directory ?? null,
      ui: { keys: contextKeys(pool, kek), crm },
    }),
    tasksRoutes({
      pool,
      audit,
      engine,
      files,
      hooks: {
        [REVIEW_CARD]: reviewHook,
        [CAMPAIGN_CARD]: campaignHook,
        [RELEASE_CARD]: releaseHook,
      },
    }),
    workflowRoutes({ pool, audit, engine: flowable }),
    supportRoutes({ pool, audit }),
    ctiRoutes({
      pool,
      audit,
      connections: { kek },
      recordings: { kek, store: files?.store ?? null },
    }),
    notifyRoutes({ pool, audit }),
    channelRoutes({ pool, audit, kek, ...config.channels }),
    identityRoutes({ pool, audit }),
    inboxRoutes({ pool, audit }),
    broadcastRoutes({ pool, audit, segments: segmentContacts }),
    contentRoutes({
      pool,
      audit,
      files,
      engine: flowable,
      campaigns: campaignVisible,
      ...(aiGateway ? { embed: gatewayEmbedder(aiGateway), gateway: aiGateway } : {}),
    }),
    marketingRoutes({
      ...{ pool, audit, crm, webUrl: config.webUrl, tenantId: config.tenantId, connectors },
      ...(aiGateway ? { ai: { gateway: aiGateway, embed: gatewayEmbedder(aiGateway) } } : {}),
    }),
    analyticsRoutes({ pool, audit, files }),
    quotaRoutes({ pool, audit }),
    calendarRoutes({ pool, audit }),
    aiRoutes({
      pool,
      audit,
      gateway: aiGateway,
      crm,
      activationGate: promptActivationGate,
      startEvalRun: startRun,
    }),
    knowledgeRoutes({
      pool,
      audit,
      files,
      ...(aiGateway ? { embed: gatewayEmbedder(aiGateway) } : {}),
    }),
    evalRoutes({
      pool,
      audit,
      assist: aiGateway ? { pool, gateway: aiGateway, embed: gatewayEmbedder(aiGateway) } : null,
    }),
    ...(crm ? [crmRoutes({ pool, audit, crm }), salesRoutes({ pool, audit, crm, kek })] : []),
    erpRoutes({ pool, audit, ...connectors }),
    ...(crm && config.jitsi
      ? [
          meetingRoutes({
            pool,
            audit,
            crm,
            minter: jitsiMinter({ pool, kek, config: config.jitsi }),
          }),
        ]
      : []),
    // T-543: recordings need no CRM or Jitsi here (the worker stores them from Jibri's folder).
    meetingRecordingRoutes({ pool, audit, kek, store: files?.store ?? null }),
  ],
});
const stopVerification = startAuditVerification(pool, app.log);
// `ops.log_level` (T-351): applied now and again on every change, without a restart.
await applyLogLevel(pool, app.log);
const logLevelEvents = await consume({
  bus,
  pool,
  consumer: 'api-log-level',
  eventTypes: [SETTING_CHANGED_EVENT],
  handler: onLogLevelChanged(pool, app.log),
});
const identityEvents = await identity?.start(bus, app.log);
// A disabled plugin's Keycloak client goes after the commit, retried until Keycloak accepts it.
const pluginEvents = identity
  ? await consume({
      bus,
      pool,
      consumer: PLUGIN_CLIENTS_CONSUMER,
      eventTypes: [PLUGIN_DISABLED_EVENT],
      handler: onPluginDisabled(identity.directory),
    })
  : null;
app.addHook('onClose', async () => {
  await stopVerification();
  await authzEvents.stop();
  await translationEvents.stop();
  await logLevelEvents.stop();
  await identityEvents?.stop();
  await pluginEvents?.stop();
  await bus.connection.drain();
  valkey.disconnect();
  await pool.end();
  await stopTelemetry();
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close());
}
await app.listen(config.listen);

/** CRM on Corteza through the least-privilege service account (T-103). */
function crmRepository(settings: NonNullable<typeof config.corteza>) {
  const address = { tenantId: settings.tenantId, name: CORTEZA_CLIENT_SECRET };
  const secret = async () => {
    const value = await readSecret(pool, kek, address);
    if (!value) throw new Error(`secret ${CORTEZA_CLIENT_SECRET} is not set (pnpm crm:setup)`);
    return value;
  };
  const { baseUrl, clientId } = settings;
  const client = cortezaClient({
    baseUrl,
    token: clientCredentialsToken({ baseUrl, clientId, secret }),
  });
  return cortezaCrm(client, { namespace: settings.namespace, lock: advisoryLock(pool) });
}

/** Attachment storage (T-117): the admin's `files.*` settings, else S3_* and CLAMAV_* from `.env`
 * (T-349); null when neither names a store (upload/download answer 503). */
async function fileServices() {
  const { tenantId } = config;
  const read = tenantId ? () => readFileEndpoints(pool, kek, tenantId) : undefined;
  const files = await liveFileServices({
    boot: fileBoot,
    ...(read ? { read } : {}),
  });
  await files?.store.ensureBucket();
  return files;
}
