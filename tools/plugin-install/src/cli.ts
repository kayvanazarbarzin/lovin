// Usage (repo root): pnpm plugin:install <bundle folder> [--ui-origin https://<plugin host>]
// Checks the bundle (signature against infra/compose/plugins/trusted/<publisher>/*.pub, image digest,
// SBOM and licenses), loads the image, records the plugin and rewrites the compose override. Then:
// pnpm stack:up:plugins. A refusal prints its code and reason: nothing is recorded or written.
// Needs Docker Engine 26 or newer. A plugin with UI slots needs `--ui-origin`: its own hostname
// (not Lavin's), which the TLS reverse proxy forwards to the 127.0.0.1 port printed at the end.
// A plugin with a channel adapter needs Lavin's channel ingress as the plugin reaches it
// (`PLUGIN_CHANNEL_URL`, else `CHANNEL_PUBLIC_URL`). Over http only the plugin webhook path is
// opened there; over https Squid sees host and port only, so the whole ingress is.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { z } from 'zod';
import { installPlugin } from './install.ts';
import type { PluginLicensePolicy } from './license.ts';
import { PluginRefusedError } from './refusal.ts';

const env = z
  .object({
    LAVIN_TENANT_ID: z.guid(),
    POSTGRES_HOST: z.string().default('127.0.0.1'),
    POSTGRES_PORT: z.coerce.number().int().positive().default(5432),
    LAVIN_APP_DB_PASSWORD: z.string().min(1),
    KEYCLOAK_PORT: z.coerce.number().int().positive().default(8080),
    OIDC_ISSUER: z.url().optional(),
    API_PORT: z.coerce.number().int().positive().default(3001),
    // As a plugin container reaches them through its proxy; the issuer must be the one the API
    // accepts (OIDC_ISSUER), or the plugin's tokens are refused.
    PLUGIN_OIDC_ISSUER: z.url().optional(),
    PLUGIN_LAVIN_API_URL: z.url().optional(),
    // Lavin's channel ingress for a channel adapter's webhook posts (T-548).
    PLUGIN_CHANNEL_URL: z.url().optional(),
    CHANNEL_PUBLIC_URL: z.url().optional(),
    // Lavin's web app, which frames a plugin's pages (T-549: the plugin's CSP frame-ancestors).
    LAVIN_WEB_URL: z.url().optional(),
  })
  .parse(process.env);

const args = parseArgs({ allowPositionals: true, options: { 'ui-origin': { type: 'string' } } });
const bundleDir = z.string().min(1).parse(args.positionals[0]);
const pool = new pg.Pool({
  host: env.POSTGRES_HOST,
  port: env.POSTGRES_PORT,
  database: 'lavin',
  user: 'lavin_app',
  password: env.LAVIN_APP_DB_PASSWORD,
  connectionTimeoutMillis: 5_000,
});
const policy = JSON.parse(
  await readFile('docs/compliance/license-policy.json', 'utf8'),
) as PluginLicensePolicy;
const webUrl = z.url({ protocol: /^https?$/ });
const context = z
  .object({
    tenantId: z.guid(),
    issuer: webUrl,
    apiUrl: webUrl,
    channelUrl: webUrl.optional(),
    webOrigin: webUrl.optional(),
  })
  .parse({
    tenantId: env.LAVIN_TENANT_ID,
    issuer:
      env.PLUGIN_OIDC_ISSUER ??
      env.OIDC_ISSUER ??
      `http://localhost:${env.KEYCLOAK_PORT}/realms/lavin`,
    apiUrl: env.PLUGIN_LAVIN_API_URL ?? `http://host.docker.internal:${env.API_PORT}`,
    channelUrl: env.PLUGIN_CHANNEL_URL ?? env.CHANNEL_PUBLIC_URL,
    webOrigin: env.LAVIN_WEB_URL ? new URL(env.LAVIN_WEB_URL).origin : undefined,
  });

try {
  const installed = await installPlugin({
    bundleDir: resolve(bundleDir),
    pluginsDir: resolve('infra/compose/plugins'),
    policy,
    pool,
    context,
    ...(args.values['ui-origin'] ? { uiOrigin: args.values['ui-origin'] } : {}),
  });
  console.log(`Installed ${installed.id} ${installed.version} as ${installed.image}`);
  console.log(`Publisher key ${installed.publisherKey}. Enable it per tenant in /admin/plugins.`);
  if (installed.ui)
    console.log(`Pages: point ${installed.ui.origin} (TLS) at 127.0.0.1:${installed.ui.port}.`);
} catch (error) {
  process.exitCode = 1;
  if (error instanceof PluginRefusedError) console.error(`Refused: ${error.message}`);
  else console.error('Plugin install failed:', error instanceof Error ? error.message : error);
} finally {
  await pool.end();
}
