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
  // Corteza (profile crm): CRM routes only when URL and client id (pnpm crm:setup) are set; the
  // client secret is read from conf.secret_ref of this installation's tenant.
  CORTEZA_API_URL: z.url().optional(),
  CORTEZA_CLIENT_ID: z.string().regex(/^\d+$/).optional(),
  CORTEZA_NAMESPACE: z.string().min(1).default('lavin_crm'),
  LAVIN_TENANT_ID: z.uuid().optional(),
  // Jitsi (profile meet, ADR-007): meeting routes only with a public URL and CRM; the signing
  // secret is `meet.jitsi_app_secret` in conf.secret_ref of each tenant.
  JITSI_PUBLIC_URL: z.url().optional(),
  JITSI_APP_ID: z.string().min(1).default('lavin'),
  JITSI_DOMAIN: z.string().min(1).default('meet.jitsi'),
  // Channel accounts (T-202): public ingress shown as webhook URLs; Bot API base for connection tests.
  CHANNEL_PUBLIC_URL: z.url().optional(),
  BALE_API_URL: z.url().optional(),
  TELEGRAM_API_URL: z.url().optional(),
  // Kavenegar SMS (T-531): only tests and development point it at a stand-in.
  KAVENEGAR_API_URL: z.url().optional(),
  // AI gateway (T-306): /ai/* and /knowledge/search call it as client lavin-api-service.
  AI_GATEWAY_URL: z.url().optional(),
  API_SERVICE_CLIENT_ID: z.string().min(1).default('lavin-api-service'),
  KEYCLOAK_API_SERVICE_CLIENT_SECRET: z.string().min(1).optional(),
  // Keycloak Admin API as client lavin-admin-api (T-345): identity settings test and apply. Off
  // without the secret or LAVIN_TENANT_ID; reached at the JWKS address (the in-network one).
  KEYCLOAK_ADMIN_API_CLIENT_SECRET: z.string().min(1).optional(),
  // Public web origin (T-321): short links are printed as `<base>/l/<code>` with this base unless
  // the tenant setting marketing.short_link_base_url says otherwise.
  LAVIN_WEB_URL: z.url().default('http://localhost:3000'),
  // Proxies whose X-Forwarded-For is believed (the web BFF relays public routes such as /l/<code>
  // with the visitor's address): comma-separated addresses or CIDRs.
  API_TRUSTED_PROXIES: z.string().default('127.0.0.1,::1'),
  // Internal services (`host:port`, comma-separated) that admin-entered endpoints may point at;
  // every other private address is refused by the SSRF guard of the settings tests (T-350).
  LAVIN_INTERNAL_HOSTS: z.string().default(''),
  // System status page (T-351): the release shown for the API, where the worker answers `/health`,
  // and the local Ollama checked when the `ai.ollama_url` setting is unset.
  LAVIN_VERSION: z.string().min(1).optional(),
  WORKER_HEALTH_URL: z.url().default('http://127.0.0.1:3002/health'),
  OLLAMA_URL: z.url().optional(),
});

function corteza(e: z.infer<typeof envSchema>) {
  if (!e.CORTEZA_API_URL || !e.CORTEZA_CLIENT_ID) return null;
  if (!e.LAVIN_TENANT_ID) throw new Error('invalid API environment: LAVIN_TENANT_ID');
  return {
    baseUrl: e.CORTEZA_API_URL,
    clientId: e.CORTEZA_CLIENT_ID,
    namespace: e.CORTEZA_NAMESPACE,
    tenantId: e.LAVIN_TENANT_ID,
  };
}

function channels(e: z.infer<typeof envSchema>) {
  return {
    ...(e.CHANNEL_PUBLIC_URL ? { publicUrl: e.CHANNEL_PUBLIC_URL } : {}),
    connection: {
      baseUrls: {
        ...(e.BALE_API_URL ? { bale: e.BALE_API_URL } : {}),
        ...(e.TELEGRAM_API_URL ? { telegram: e.TELEGRAM_API_URL } : {}),
        ...(e.KAVENEGAR_API_URL ? { kavenegar: e.KAVENEGAR_API_URL } : {}),
      },
      internalHosts: commaList(e.LAVIN_INTERNAL_HOSTS),
    },
  };
}

function system(e: z.infer<typeof envSchema>) {
  return {
    version: e.LAVIN_VERSION ?? null,
    workerHealthUrl: e.WORKER_HEALTH_URL,
    ollamaUrl: e.OLLAMA_URL ?? null,
  };
}

function flowable(e: z.infer<typeof envSchema>) {
  if (!e.FLOWABLE_REST_URL || !e.FLOWABLE_REST_PASSWORD) return null;
  return {
    baseUrl: e.FLOWABLE_REST_URL,
    username: e.FLOWABLE_REST_USER,
    password: e.FLOWABLE_REST_PASSWORD,
  };
}

function aiGateway(e: z.infer<typeof envSchema>, issuer: string) {
  if (!e.AI_GATEWAY_URL || !e.KEYCLOAK_API_SERVICE_CLIENT_SECRET) return null;
  return {
    url: e.AI_GATEWAY_URL,
    tokenUrl: `${issuer}/protocol/openid-connect/token`,
    clientId: e.API_SERVICE_CLIENT_ID,
    secret: e.KEYCLOAK_API_SERVICE_CLIENT_SECRET,
  };
}

function keycloakAdmin(e: z.infer<typeof envSchema>, jwksUrl: string) {
  if (!e.KEYCLOAK_ADMIN_API_CLIENT_SECRET || !e.LAVIN_TENANT_ID) return null;
  return {
    login: {
      url: jwksUrl.replace(/\/realms\/[^/]+\/protocol\/openid-connect\/certs$/, ''),
      clientId: 'lavin-admin-api',
      clientSecret: e.KEYCLOAK_ADMIN_API_CLIENT_SECRET,
    },
    tenantId: e.LAVIN_TENANT_ID,
  };
}

const commaList = (value: string) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

export function loadConfig(env: NodeJS.ProcessEnv) {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const names = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(`invalid API environment: ${names} (see env.example)`);
  }
  const e = parsed.data;
  const issuer = e.OIDC_ISSUER ?? `http://localhost:${e.KEYCLOAK_PORT}/realms/lavin`;
  const jwksUrl = e.OIDC_JWKS_URL ?? `${issuer}/protocol/openid-connect/certs`;
  return {
    listen: { host: e.API_HOST, port: e.API_PORT },
    trustedProxies: commaList(e.API_TRUSTED_PROXIES),
    internalHosts: commaList(e.LAVIN_INTERNAL_HOSTS),
    webUrl: e.LAVIN_WEB_URL,
    oidc: { issuer, audience: 'lavin-api', jwksUrl },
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
    // The installation's tenant: its admin settings name the file store (T-349).
    tenantId: e.LAVIN_TENANT_ID ?? null,
    flowable: flowable(e),
    corteza: corteza(e),
    channels: channels(e),
    aiGateway: aiGateway(e, issuer),
    keycloakAdmin: keycloakAdmin(e, jwksUrl),
    jitsi: e.JITSI_PUBLIC_URL
      ? { publicUrl: e.JITSI_PUBLIC_URL, appId: e.JITSI_APP_ID, domain: e.JITSI_DOMAIN }
      : null,
    system: system(e),
  };
}
