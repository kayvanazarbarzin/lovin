// Usage (repo root): pnpm plugin:install <bundle folder>
// Checks the bundle (signature against infra/compose/plugins/trusted/<publisher>/*.pub, image digest,
// SBOM and licenses), loads the image, records the plugin and rewrites the compose override. Then:
// pnpm stack:up:plugins. A refusal prints its code and reason: nothing is recorded or written.
// Needs Docker Engine 26 or newer.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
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
  })
  .parse(process.env);

const bundleDir = z.string().min(1).parse(process.argv[2]);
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
const context = z.object({ tenantId: z.guid(), issuer: webUrl, apiUrl: webUrl }).parse({
  tenantId: env.LAVIN_TENANT_ID,
  issuer:
    env.PLUGIN_OIDC_ISSUER ??
    env.OIDC_ISSUER ??
    `http://localhost:${env.KEYCLOAK_PORT}/realms/lavin`,
  apiUrl: env.PLUGIN_LAVIN_API_URL ?? `http://host.docker.internal:${env.API_PORT}`,
});

try {
  const installed = await installPlugin({
    bundleDir: resolve(bundleDir),
    pluginsDir: resolve('infra/compose/plugins'),
    policy,
    pool,
    context,
  });
  console.log(`Installed ${installed.id} ${installed.version} as ${installed.image}`);
  console.log(`Publisher key ${installed.publisherKey}. Enable it per tenant in /admin/plugins.`);
} catch (error) {
  process.exitCode = 1;
  if (error instanceof PluginRefusedError) console.error(`Refused: ${error.message}`);
  else console.error('Plugin install failed:', error instanceof Error ? error.message : error);
} finally {
  await pool.end();
}
