// Worker configuration from the environment (validated at boot; values never logged). Engine and
// CRM jobs are optional: they run only when their connection settings are present.
import { loadFileConfig } from '@lavin/files';
import { z } from 'zod';

const port = z.coerce.number().int().positive();
const envSchema = z.object({
  POSTGRES_HOST: z.string().default('127.0.0.1'),
  POSTGRES_PORT: port.default(5432),
  LAVIN_APP_DB_PASSWORD: z.string().min(1),
  NATS_HOST: z.string().default('127.0.0.1'),
  NATS_PORT: port.default(4222),
  NATS_PASSWORD: z.string().min(1),
  // The installation's tenant; engine events carry no tenant of their own.
  LAVIN_TENANT_ID: z.uuid(),
  // The web app's address: base of public pages unless the tenant sets one (SEO audit, T-512).
  LAVIN_WEB_URL: z.url().default('http://localhost:3000'),
  // Directory shared with the sandboxed media runner (T-516); media jobs are off without it.
  MEDIA_JOBS_DIR: z.string().min(1).optional(),
  MEDIA_RESULT_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(900),
  // Jibri's recordings folder (T-543), read-write: finished recordings are copied sealed, then
  // deleted; off without it (or without LAVIN_KEK_FILE and object storage).
  MEET_RECORDINGS_DIR: z.string().min(1).optional(),
  // Key-encryption key file for conf.secret_ref (connector credentials such as the Corteza token).
  LAVIN_KEK_FILE: z.string().min(1).optional(),
  // Flowable engine database (reads and marks `lavin_outbox`); without a password the relay is off.
  FLOWABLE_DB_HOST: z.string().optional(),
  FLOWABLE_DB_PORT: port.optional(),
  FLOWABLE_DB_USER: z.string().min(1).default('flowable'),
  FLOWABLE_DB_NAME: z.string().min(1).default('flowable'),
  FLOWABLE_DB_PASSWORD: z.string().min(1).optional(),
  // Flowable REST, for consumers that start processes (support-starter).
  FLOWABLE_REST_URL: z.url().optional(),
  FLOWABLE_REST_USER: z.string().min(1).default('lavin-facade'),
  FLOWABLE_REST_PASSWORD: z.string().min(1).optional(),
  // Corteza (profile crm): auth client id from `pnpm crm:setup`; its secret is in conf.secret_ref.
  CORTEZA_API_URL: z.url().optional(),
  CORTEZA_CLIENT_ID: z.string().regex(/^\d+$/).optional(),
  CORTEZA_NAMESPACE: z.string().min(1).default('lavin_crm'),
  // BPM service tasks (T-118): the external worker calls the Core API as Keycloak client
  // WORKER_CLIENT_ID; on only when CORE_API_URL is set (then the rest is required).
  CORE_API_URL: z.url().optional(),
  OIDC_ISSUER: z.url().optional(),
  KEYCLOAK_PORT: port.default(8080),
  WORKER_CLIENT_ID: z.string().min(1).default('lavin-worker'),
  KEYCLOAK_WORKER_CLIENT_SECRET: z.string().min(1).optional(),
  // AD sync (T-345) through the Keycloak Admin API as client lavin-admin-api; off without it.
  KEYCLOAK_ADMIN_API_CLIENT_SECRET: z.string().min(1).optional(),
  // Knowledge ingestion (T-304): embeds through the AI gateway as WORKER_CLIENT_ID; on only with
  // AI_GATEWAY_URL, KEYCLOAK_WORKER_CLIENT_SECRET and object storage (S3_*).
  AI_GATEWAY_URL: z.url().optional(),
  // Channel senders (T-122): email and Bale consumers of message.send.requested.v1; on only when
  // LAVIN_KEK_FILE (account secrets) and CHANNEL_PUBLIC_URL (unsubscribe links) are both set.
  CHANNEL_PUBLIC_URL: z.url().optional(),
  BALE_API_URL: z.url().optional(),
  TELEGRAM_API_URL: z.url().optional(),
  RUBIKA_API_URL: z.url().optional(),
  // Kavenegar SMS (T-531): only tests and development point it at a stand-in.
  KAVENEGAR_API_URL: z.url().optional(),
  // Hosts (host or host:port, comma separated) an admin-defined SMS panel (T-531) may reach over
  // http or at a private address; empty in production.
  LAVIN_INTERNAL_HOSTS: z.string().default(''),
  // Valkey for the per-account send rate limit and per-channel circuit breaker (T-212), shared by
  // every worker process; without a password channel sends run unthrottled.
  VALKEY_HOST: z.string().default('127.0.0.1'),
  VALKEY_PORT: port.default(6379),
  VALKEY_PASSWORD: z.string().min(1).optional(),
  // IMAP poll interval of active email accounts (T-206).
  CHANNEL_IMAP_POLL_MS: z.coerce.number().int().min(100).default(60_000),
  // Alertmanager's webhook `POST /alerts` on the health port (T-412): on only with this token and
  // LAVIN_KEK_FILE (the notification account's SMTP secret).
  ALERT_WEBHOOK_TOKEN: z.string().min(32).optional(),
  WORKER_HEALTH_HOST: z.string().default('127.0.0.1'),
  WORKER_HEALTH_PORT: z.coerce.number().int().min(0).default(3002),
  // The release reported by `/health` for the system status page (T-351).
  LAVIN_VERSION: z.string().min(1).optional(),
  // Idle poll interval of the engine relay; the outbox relay wakes on NOTIFY.
  WORKER_POLL_MS: z.coerce.number().int().positive().default(250),
});

function engineDatabase(e: z.infer<typeof envSchema>) {
  if (!e.FLOWABLE_DB_PASSWORD) return null;
  return {
    host: e.FLOWABLE_DB_HOST ?? e.POSTGRES_HOST,
    port: e.FLOWABLE_DB_PORT ?? e.POSTGRES_PORT,
    user: e.FLOWABLE_DB_USER,
    password: e.FLOWABLE_DB_PASSWORD,
    database: e.FLOWABLE_DB_NAME,
  };
}

function corteza(e: z.infer<typeof envSchema>) {
  if (!e.CORTEZA_API_URL) return null;
  const missing = [
    ...(e.LAVIN_KEK_FILE ? [] : ['LAVIN_KEK_FILE']),
    ...(e.CORTEZA_CLIENT_ID ? [] : ['CORTEZA_CLIENT_ID']),
  ];
  if (!e.LAVIN_KEK_FILE || !e.CORTEZA_CLIENT_ID)
    throw new Error(`invalid worker environment: ${missing.join(', ')}`);
  return {
    baseUrl: e.CORTEZA_API_URL,
    namespace: e.CORTEZA_NAMESPACE,
    kekFile: e.LAVIN_KEK_FILE,
    clientId: e.CORTEZA_CLIENT_ID,
  };
}

function serviceTasks(e: z.infer<typeof envSchema>) {
  if (!e.CORE_API_URL) return null;
  const missing = [
    ...(e.KEYCLOAK_WORKER_CLIENT_SECRET ? [] : ['KEYCLOAK_WORKER_CLIENT_SECRET']),
    ...(e.FLOWABLE_REST_URL && e.FLOWABLE_REST_PASSWORD ? [] : ['FLOWABLE_REST_URL/PASSWORD']),
  ];
  if (missing.length || !e.KEYCLOAK_WORKER_CLIENT_SECRET)
    throw new Error(`invalid worker environment: ${missing.join(', ')}`);
  const issuer = e.OIDC_ISSUER ?? `http://localhost:${e.KEYCLOAK_PORT}/realms/lavin`;
  return {
    coreApiUrl: e.CORE_API_URL,
    tokenUrl: `${issuer}/protocol/openid-connect/token`,
    clientId: e.WORKER_CLIENT_ID,
    secret: e.KEYCLOAK_WORKER_CLIENT_SECRET,
  };
}

function knowledge(e: z.infer<typeof envSchema>) {
  if (!e.AI_GATEWAY_URL) return null;
  if (!e.KEYCLOAK_WORKER_CLIENT_SECRET)
    throw new Error('invalid worker environment: KEYCLOAK_WORKER_CLIENT_SECRET');
  const issuer = e.OIDC_ISSUER ?? `http://localhost:${e.KEYCLOAK_PORT}/realms/lavin`;
  return {
    gatewayUrl: e.AI_GATEWAY_URL,
    tokenUrl: `${issuer}/protocol/openid-connect/token`,
    clientId: e.WORKER_CLIENT_ID,
    secret: e.KEYCLOAK_WORKER_CLIENT_SECRET,
  };
}

function channels(e: z.infer<typeof envSchema>) {
  if (!e.LAVIN_KEK_FILE || !e.CHANNEL_PUBLIC_URL) return null;
  return {
    kekFile: e.LAVIN_KEK_FILE,
    publicUrl: e.CHANNEL_PUBLIC_URL,
    imapPollMs: e.CHANNEL_IMAP_POLL_MS,
    internalHosts: e.LAVIN_INTERNAL_HOSTS.split(',')
      .map((host) => host.trim())
      .filter(Boolean),
    valkey: e.VALKEY_PASSWORD
      ? { host: e.VALKEY_HOST, port: e.VALKEY_PORT, password: e.VALKEY_PASSWORD }
      : null,
    baseUrls: {
      ...(e.BALE_API_URL ? { bale: e.BALE_API_URL } : {}),
      ...(e.TELEGRAM_API_URL ? { telegram: e.TELEGRAM_API_URL } : {}),
      ...(e.RUBIKA_API_URL ? { rubika: e.RUBIKA_API_URL } : {}),
      ...(e.KAVENEGAR_API_URL ? { kavenegar: e.KAVENEGAR_API_URL } : {}),
    },
  };
}

function alertWebhook(e: z.infer<typeof envSchema>) {
  if (!e.ALERT_WEBHOOK_TOKEN || !e.LAVIN_KEK_FILE) return null;
  return { token: e.ALERT_WEBHOOK_TOKEN, kekFile: e.LAVIN_KEK_FILE };
}

function keycloakAdmin(e: z.infer<typeof envSchema>) {
  if (!e.KEYCLOAK_ADMIN_API_CLIENT_SECRET) return null;
  const issuer = e.OIDC_ISSUER ?? `http://localhost:${e.KEYCLOAK_PORT}/realms/lavin`;
  return {
    url: issuer.replace(/\/realms\/[^/]+$/, ''),
    clientId: 'lavin-admin-api',
    clientSecret: e.KEYCLOAK_ADMIN_API_CLIENT_SECRET,
  };
}

function flowableRest(e: z.infer<typeof envSchema>) {
  if (!e.FLOWABLE_REST_URL || !e.FLOWABLE_REST_PASSWORD) return null;
  const { FLOWABLE_REST_URL: baseUrl, FLOWABLE_REST_USER: username } = e;
  return { baseUrl, username, password: e.FLOWABLE_REST_PASSWORD };
}

export function loadConfig(env: NodeJS.ProcessEnv) {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const names = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(`invalid worker environment: ${names} (see env.example)`);
  }
  const e = parsed.data;
  return {
    tenantId: e.LAVIN_TENANT_ID,
    webUrl: e.LAVIN_WEB_URL,
    media: e.MEDIA_JOBS_DIR
      ? { jobsDir: e.MEDIA_JOBS_DIR, resultTimeoutMs: e.MEDIA_RESULT_TIMEOUT_SECONDS * 1000 }
      : null,
    meetRecordingsDir: e.MEET_RECORDINGS_DIR ?? null,
    database: {
      host: e.POSTGRES_HOST,
      port: e.POSTGRES_PORT,
      user: 'lavin_app',
      password: e.LAVIN_APP_DB_PASSWORD,
      database: 'lavin',
    },
    nats: { servers: `${e.NATS_HOST}:${e.NATS_PORT}`, user: 'lavin', pass: e.NATS_PASSWORD },
    engineDatabase: engineDatabase(e),
    flowable: flowableRest(e),
    corteza: corteza(e),
    serviceTasks: serviceTasks(e),
    channels: channels(e),
    knowledge: knowledge(e),
    keycloakAdmin: keycloakAdmin(e),
    // Antivirus re-scan of attachments (T-117): on with S3_* and CLAMAV_HOST; the admin's
    // `files.*` settings win when LAVIN_KEK_FILE is set (T-349).
    files: loadFileConfig(env),
    kekFile: e.LAVIN_KEK_FILE ?? null,
    health: { host: e.WORKER_HEALTH_HOST, port: e.WORKER_HEALTH_PORT },
    alerts: alertWebhook(e),
    aiGatewayUrl: e.AI_GATEWAY_URL ?? null,
    version: e.LAVIN_VERSION ?? null,
    pollMs: e.WORKER_POLL_MS,
  };
}

export type WorkerConfig = ReturnType<typeof loadConfig>;
