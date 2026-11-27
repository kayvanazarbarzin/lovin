// Process-wide BFF dependencies, created on first use (kept on globalThis across dev reloads).
import { createRemoteJWKSet } from 'jose';
import { Redis } from 'ioredis';
import * as oidc from 'openid-client';
import type { AuthDeps } from './auth/flow.ts';
import { loginStore, sessionStore } from './auth/store.ts';
import { loadWebConfig, type WebConfig } from './config.ts';

interface Server {
  config: WebConfig;
  auth: AuthDeps;
}

const holder = globalThis as typeof globalThis & { lavinWeb?: Promise<Server> | undefined };

async function create(): Promise<Server> {
  const config = loadWebConfig(process.env);
  const insecure = config.issuer.startsWith('http://');
  const configuration = await oidc.discovery(
    new URL(config.issuer),
    config.clientId,
    config.clientSecret,
    undefined,
    insecure ? { execute: [oidc.allowInsecureRequests] } : undefined,
  );
  const jwksUri = configuration.serverMetadata().jwks_uri;
  if (!jwksUri) throw new Error('issuer publishes no jwks_uri');
  const redis = new Redis({ ...config.valkey, maxRetriesPerRequest: 2 });
  const auth: AuthDeps = {
    oidc: configuration,
    logins: loginStore(redis),
    sessions: sessionStore(redis),
    webUrl: config.webUrl,
    clientId: config.clientId,
    jwks: createRemoteJWKSet(new URL(jwksUri)),
  };
  return { config, auth };
}

export function server(): Promise<Server> {
  holder.lavinWeb ??= create().catch((error: unknown) => {
    holder.lavinWeb = undefined;
    throw error;
  });
  return holder.lavinWeb;
}
