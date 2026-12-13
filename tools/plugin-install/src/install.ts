// `pnpm plugin:install <bundle>` (T-545; ADR-012 §4: install = operator, enable = panel). After every
// bundle check passed: load and tag the image, keep or create the client key, write the plugin's
// squid.conf, record it in `conf.plugin`, then rewrite the compose override for all installed
// plugins. Installing enables nothing: a tenant enables a plugin in the panel with two admins.
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { verifyBundle, type VerifiedBundle } from './bundle.ts';
import { renderOverride, slug, type ComposeContext, type InstalledPlugin } from './compose.ts';
import { dockerImages, loadVerifiedImage, type DockerImages } from './docker.ts';
import { newClientKey, publicJwk } from './keys.ts';
import type { PluginLicensePolicy } from './license.ts';
import { manifestSchema, type PluginManifest } from './manifest.ts';
import { renderSquidConf } from './squid.ts';

export const OVERRIDE_FILE = 'docker-compose.plugins.json';
export const TRUST_DIR = 'trusted';

export interface InstallOptions {
  bundleDir: string;
  /** `infra/compose/plugins`: trusted publisher keys, one folder per plugin, the override. */
  pluginsDir: string;
  policy: PluginLicensePolicy;
  pool: Pool;
  context: ComposeContext;
  docker?: DockerImages;
}

export const imageTag = (manifest: PluginManifest) =>
  `lavin-plugin/${slug(manifest.id)}:${manifest.version}`;

/** The existing key survives a reinstall (enabled Keycloak clients keep its public key). */
async function clientKey(folder: string) {
  const path = join(folder, 'client-key.pem');
  const existing = await readFile(path, 'utf8').catch(() => null);
  if (existing) return publicJwk(existing);
  const key = newClientKey();
  // Readable by the container's non-root user through the secret mount; the folder is 0700.
  await writeFile(path, key.privatePem, { mode: 0o644 });
  return key.publicJwk;
}

async function record(pool: Pool, bundle: VerifiedBundle, jwk: object) {
  const { manifest } = bundle;
  await pool.query(
    `INSERT INTO conf.plugin
       (id, version, publisher, publisher_key, image_digest, license, manifest, client_jwk)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, publisher = EXCLUDED.publisher,
       publisher_key = EXCLUDED.publisher_key, image_digest = EXCLUDED.image_digest,
       license = EXCLUDED.license, manifest = EXCLUDED.manifest, client_jwk = EXCLUDED.client_jwk,
       installed_at = now()`,
    [
      manifest.id,
      manifest.version,
      manifest.publisher,
      bundle.publisherKey,
      manifest.image.digest,
      manifest.license,
      JSON.stringify(manifest),
      JSON.stringify(jwk),
    ],
  );
}

async function installedPlugins(pool: Pool): Promise<InstalledPlugin[]> {
  const { rows } = await pool.query<{ manifest: unknown }>(
    'SELECT manifest FROM conf.plugin ORDER BY id',
  );
  return rows.map((row) => {
    const manifest = manifestSchema.parse(row.manifest);
    return { manifest, image: imageTag(manifest) };
  });
}

export async function installPlugin(options: InstallOptions) {
  const trustDir = join(options.pluginsDir, TRUST_DIR);
  const bundle = await verifyBundle(options.bundleDir, { trustDir, policy: options.policy });
  const { manifest } = bundle;
  const image = await loadVerifiedImage(options.docker ?? dockerImages, {
    image: bundle.image,
    tag: imageTag(manifest),
  });
  const folder = join(options.pluginsDir, manifest.id);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await chmod(folder, 0o700);
  const jwk = await clientKey(folder);
  const lavinUrls = [options.context.apiUrl, options.context.issuer];
  const squid = renderSquidConf({ pluginId: manifest.id, egress: manifest.egress, lavinUrls });
  await writeFile(join(folder, 'squid.conf'), squid, { mode: 0o644 });
  await record(options.pool, bundle, jwk);
  const override = renderOverride(await installedPlugins(options.pool), options.context);
  await writeFile(join(options.pluginsDir, OVERRIDE_FILE), override);
  return { id: manifest.id, version: manifest.version, image, publisherKey: bundle.publisherKey };
}
