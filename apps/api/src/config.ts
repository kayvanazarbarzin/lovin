// Runtime configuration from the environment (validated at boot; values never logged).
import { z } from 'zod';

const envSchema = z.object({
  API_HOST: z.string().default('127.0.0.1'),
  API_PORT: z.coerce.number().int().positive().default(3001),
  KEYCLOAK_PORT: z.coerce.number().int().positive().default(8080),
  // Must equal the `iss` of tokens, i.e. the browser-facing Keycloak URL.
  OIDC_ISSUER: z.url().optional(),
  // Where the API fetches keys; differs from the issuer inside a container network.
  OIDC_JWKS_URL: z.url().optional(),
  POSTGRES_HOST: z.string().default('127.0.0.1'),
  POSTGRES_PORT: z.coerce.number().int().positive().default(5432),
  LAVIN_APP_DB_PASSWORD: z.string().min(1),
  NATS_HOST: z.string().default('127.0.0.1'),
  NATS_PORT: z.coerce.number().int().positive().default(4222),
  NATS_PASSWORD: z.string().min(1),
  VALKEY_HOST: z.string().default('127.0.0.1'),
  VALKEY_PORT: z.coerce.number().int().positive().default(6379),
  VALKEY_PASSWORD: z.string().min(1),
  // File with the base64 key-encryption key for conf.secret_ref, mounted read-only in containers.
  LAVIN_KEK_FILE: z.string().min(1),
  // Flowable REST (profile bpm); without it BPM features stay off.
  FLOWABLE_REST_URL: z.url().optional(),
  FLOWABLE_REST_USER: z.string().min(1).default('lavin-facade'),
  FLOWABLE_REST_PASSWORD: z.string().min(1).optional(),
});

export function loadConfig(env: NodeJS.ProcessEnv) {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const names = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(`invalid API environment: ${names} (see env.example)`);
  }
  const e = parsed.data;
  const issuer = e.OIDC_ISSUER ?? `http://localhost:${e.KEYCLOAK_PORT}/realms/lavin`;
  return {
    listen: { host: e.API_HOST, port: e.API_PORT },
    oidc: {
      issuer,
      audience: 'lavin-api',
      jwksUrl: e.OIDC_JWKS_URL ?? `${issuer}/protocol/openid-connect/certs`,
    },
    database: {
      host: e.POSTGRES_HOST,
      port: e.POSTGRES_PORT,
      user: 'lavin_app',
      password: e.LAVIN_APP_DB_PASSWORD,
      database: 'lavin',
    },
    nats: { servers: `${e.NATS_HOST}:${e.NATS_PORT}`, user: 'lavin', pass: e.NATS_PASSWORD },
    valkey: { host: e.VALKEY_HOST, port: e.VALKEY_PORT, password: e.VALKEY_PASSWORD },
    kekFile: e.LAVIN_KEK_FILE,
    flowable:
      e.FLOWABLE_REST_URL && e.FLOWABLE_REST_PASSWORD
        ? {
            baseUrl: e.FLOWABLE_REST_URL,
            username: e.FLOWABLE_REST_USER,
            password: e.FLOWABLE_REST_PASSWORD,
          }
        : null,
  };
}
