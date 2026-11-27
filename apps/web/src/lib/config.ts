// Web (BFF) configuration from the environment, validated once; values are never logged.
import { z } from 'zod';

const schema = z.object({
  LAVIN_WEB_URL: z.url(),
  // Browser-facing issuer; default the local Keycloak.
  OIDC_ISSUER: z.url().optional(),
  KEYCLOAK_PORT: z.coerce.number().int().positive().default(8080),
  KEYCLOAK_WEB_CLIENT_SECRET: z.string().min(1),
  VALKEY_HOST: z.string().default('127.0.0.1'),
  VALKEY_PORT: z.coerce.number().int().positive().default(6379),
  VALKEY_PASSWORD: z.string().min(1),
  LAVIN_API_URL: z.url().default('http://127.0.0.1:3001'),
});

export interface WebConfig {
  webUrl: URL;
  issuer: string;
  clientId: string;
  clientSecret: string;
  valkey: { host: string; port: number; password: string };
  apiUrl: string;
}

export function loadWebConfig(env: NodeJS.ProcessEnv): WebConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const names = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(`invalid web environment: ${names} (see env.example)`);
  }
  const e = parsed.data;
  return {
    webUrl: new URL(e.LAVIN_WEB_URL),
    issuer: e.OIDC_ISSUER ?? `http://localhost:${e.KEYCLOAK_PORT}/realms/lavin`,
    clientId: 'lavin-web',
    clientSecret: e.KEYCLOAK_WEB_CLIENT_SECRET,
    valkey: { host: e.VALKEY_HOST, port: e.VALKEY_PORT, password: e.VALKEY_PASSWORD },
    apiUrl: e.LAVIN_API_URL,
  };
}
