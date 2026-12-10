// eval-service configuration from the environment (validated at boot; values never logged). The
// runner calls the AI gateway (judges) and the Core API (chat targets) as Keycloak client
// `lavin-eval-service`; without CORE_API_URL only `fixture` targets can run.
import { z } from 'zod';

const port = z.coerce.number().int().positive();
const envSchema = z.object({
  POSTGRES_HOST: z.string().default('127.0.0.1'),
  POSTGRES_PORT: port.default(5432),
  LAVIN_APP_DB_PASSWORD: z.string().min(1),
  OIDC_ISSUER: z.url().optional(),
  KEYCLOAK_PORT: port.default(8080),
  KEYCLOAK_EVAL_SERVICE_CLIENT_SECRET: z.string().min(1),
  AI_GATEWAY_URL: z.url(),
  CORE_API_URL: z.url().optional(),
  EVAL_POLL_MS: z.coerce.number().int().min(100).default(5000),
  EVAL_LEASE_SECONDS: z.coerce.number().int().min(10).max(3600).default(120),
});

const databaseSchema = envSchema.pick({
  POSTGRES_HOST: true,
  POSTGRES_PORT: true,
  LAVIN_APP_DB_PASSWORD: true,
});

/** Only the database connection (the gate CLI reads stored runs and calls nothing else). */
export function loadDatabaseConfig(env: NodeJS.ProcessEnv) {
  const e = databaseSchema.parse(env);
  return {
    host: e.POSTGRES_HOST,
    port: e.POSTGRES_PORT,
    user: 'lavin_app',
    password: e.LAVIN_APP_DB_PASSWORD,
    database: 'lavin',
  };
}

export function loadConfig(env: NodeJS.ProcessEnv) {
  const e = envSchema.parse(env);
  const issuer = e.OIDC_ISSUER ?? `http://localhost:${e.KEYCLOAK_PORT}/realms/lavin`;
  return {
    database: loadDatabaseConfig(env),
    token: {
      tokenUrl: `${issuer}/protocol/openid-connect/token`,
      clientId: 'lavin-eval-service',
      secret: e.KEYCLOAK_EVAL_SERVICE_CLIENT_SECRET,
    },
    gatewayUrl: e.AI_GATEWAY_URL,
    apiUrl: e.CORE_API_URL,
    pollMs: e.EVAL_POLL_MS,
    leaseSeconds: e.EVAL_LEASE_SECONDS,
  };
}
