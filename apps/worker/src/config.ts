// Worker configuration from the environment (validated at boot; values never logged). Engine and
// CRM jobs are optional: they run only when their connection settings are present.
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
  WORKER_HEALTH_HOST: z.string().default('127.0.0.1'),
  WORKER_HEALTH_PORT: z.coerce.number().int().min(0).default(3002),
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

export function loadConfig(env: NodeJS.ProcessEnv) {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const names = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(`invalid worker environment: ${names} (see env.example)`);
  }
  const e = parsed.data;
  return {
    tenantId: e.LAVIN_TENANT_ID,
    database: {
      host: e.POSTGRES_HOST,
      port: e.POSTGRES_PORT,
      user: 'lavin_app',
      password: e.LAVIN_APP_DB_PASSWORD,
      database: 'lavin',
    },
    nats: { servers: `${e.NATS_HOST}:${e.NATS_PORT}`, user: 'lavin', pass: e.NATS_PASSWORD },
    engineDatabase: engineDatabase(e),
    flowable:
      e.FLOWABLE_REST_URL && e.FLOWABLE_REST_PASSWORD
        ? {
            baseUrl: e.FLOWABLE_REST_URL,
            username: e.FLOWABLE_REST_USER,
            password: e.FLOWABLE_REST_PASSWORD,
          }
        : null,
    corteza: corteza(e),
    health: { host: e.WORKER_HEALTH_HOST, port: e.WORKER_HEALTH_PORT },
    pollMs: e.WORKER_POLL_MS,
  };
}

export type WorkerConfig = ReturnType<typeof loadConfig>;
