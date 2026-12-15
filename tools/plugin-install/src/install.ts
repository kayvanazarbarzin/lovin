// `pnpm plugin:install <bundle>` (T-545; ADR-012 §4: install = operator, enable = panel). After every
// bundle check passed, under one install lock and with the plugin's row locked against approvals:
// refuse a reinstall that would change what enabled tenants approved, load and tag the image, keep
// or create the client key, record the plugin in `conf.plugin`; then write its squid.conf and the
// compose override for all installed plugins. Installing enables nothing: a tenant enables a plugin
// in the panel with two admins.
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Pool, PoolClient } from 'pg';
import { verifyBundle, type VerifiedBundle } from './bundle.ts';
import {
  renderOverride,
  requireChannelUrl,
  slug,
  type ComposeContext,
  type InstalledPlugin,
} from './compose.ts';
import { loadVerifiedImage, requireDockerEngine } from './docker.ts';
import { newClientKey, publicJwk, thumbprint, type PublicJwk } from './keys.ts';
import type { PluginLicensePolicy } from './license.ts';
import { manifestSchema, type PluginManifest } from './manifest.ts';
import { refuse } from './refusal.ts';
import { renderSquidConf } from './squid.ts';
import { uiOrigin, uiPort } from './ui.ts';

export const OVERRIDE_FILE = 'docker-compose.plugins.json';
export const TRUST_DIR = 'trusted';
const KEY_FILE = 'client-key.pem';

export interface InstallOptions {
  bundleDir: string;
  /** `infra/compose/plugins`: trusted publisher keys, one folder per plugin, the override. */
  pluginsDir: string;
  policy: PluginLicensePolicy;
  pool: Pool;
  context: ComposeContext;
  /** The plugin's own origin for its UI slots (operator, `--ui-origin`); needed when it has slots. */
  uiOrigin?: string;
}

interface Ui {
  origin: string;
  port: number;
}

export const imageTag = (manifest: PluginManifest) =>
  `lavin-plugin/${slug(manifest.id)}:${manifest.version}`;

/** The existing key survives a reinstall; a new one is written only once every check passed. */
async function clientKey(folder: string) {
  const existing = await readFile(join(folder, KEY_FILE), 'utf8').catch(() => null);
  if (existing) return { privatePem: null, publicJwk: publicJwk(existing) };
  return newClientKey();
}

/** Enabled tenants approved this key and these permissions; a reinstall may not change either. */
async function refuseInUse(tx: PoolClient, manifest: PluginManifest, jwk: PublicJwk) {
  const current = await tx.query<{ client_jwk: PublicJwk }>(
    'SELECT client_jwk FROM conf.plugin WHERE id = $1 FOR UPDATE',
    [manifest.id],
  );
  const enabled = await tx.query<{ permissions: string[] }>(
    'SELECT permissions FROM conf.plugin_tenant WHERE plugin_id = $1 AND enabled',
    [manifest.id],
  );
  const row = current.rows[0];
  if (!row || enabled.rows.length === 0) return;
  const tenants = `${enabled.rows.length} tenant(s)`;
  if (thumbprint(row.client_jwk) !== thumbprint(jwk))
    refuse('PLUGIN_IN_USE', `its client key would change while ${tenants} have it enabled`);
  const granted = new Set(enabled.rows.flatMap((item) => item.permissions));
  const dropped = [...granted].filter((key) => !manifest.permissions.includes(key));
  if (dropped.length > 0)
    refuse('PLUGIN_IN_USE', `${dropped.join(', ')} is still granted in ${tenants}`);
}

async function record(
  tx: PoolClient,
  bundle: VerifiedBundle,
  input: { jwk: PublicJwk; ui: Ui | null },
) {
  const { manifest } = bundle;
  await tx.query(
    `INSERT INTO conf.plugin (id, version, publisher, publisher_key, image_digest, license,
       manifest, client_jwk, ui_origin, ui_port)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, publisher = EXCLUDED.publisher,
       publisher_key = EXCLUDED.publisher_key, image_digest = EXCLUDED.image_digest,
       license = EXCLUDED.license, manifest = EXCLUDED.manifest, client_jwk = EXCLUDED.client_jwk,
       ui_origin = EXCLUDED.ui_origin, ui_port = EXCLUDED.ui_port, installed_at = now()`,
    [
      manifest.id,
      manifest.version,
      manifest.publisher,
      bundle.publisherKey,
      manifest.image.digest,
      manifest.license,
      JSON.stringify(manifest),
      JSON.stringify(input.jwk),
      input.ui?.origin ?? null,
      input.ui?.port ?? null,
    ],
  );
}

async function installedPlugins(tx: PoolClient): Promise<InstalledPlugin[]> {
  const { rows } = await tx.query<{
    manifest: unknown;
    ui_port: number | null;
    ui_origin: string | null;
  }>('SELECT manifest, ui_port, ui_origin FROM conf.plugin ORDER BY id');
  return rows.map((row) => {
    const manifest = manifestSchema.parse(row.manifest);
    return { manifest, image: imageTag(manifest), uiPort: row.ui_port, uiOrigin: row.ui_origin };
  });
}

/** Write-then-rename, so a running proxy or `compose up` never reads half a file. */
async function writeAtomic(path: string, content: string, mode = 0o644) {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, content, { mode });
  await rename(temporary, path);
}

async function pluginFolder(options: InstallOptions, pluginId: string) {
  const folder = join(options.pluginsDir, pluginId);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await chmod(folder, 0o700);
  return folder;
}

/** Inside the install transaction: checks, image, key, row. */
async function register(tx: PoolClient, options: InstallOptions, bundle: VerifiedBundle) {
  const { manifest } = bundle;
  const origin = uiOrigin(manifest, options.uiOrigin);
  requireChannelUrl(manifest, options.context);
  const folder = await pluginFolder(options, manifest.id);
  const key = await clientKey(folder);
  await refuseInUse(tx, manifest, key.publicJwk);
  const ui = origin ? { origin, port: await uiPort(tx, manifest.id) } : null;
  const image = await loadVerifiedImage({ image: bundle.image, tag: imageTag(manifest) });
  // Readable by the container's non-root user through the secret mount; the folder is 0700.
  if (key.privatePem) await writeAtomic(join(folder, KEY_FILE), key.privatePem);
  await record(tx, bundle, { jwk: key.publicJwk, ui });
  return { folder, image, ui };
}

async function locked<T>(pool: Pool, work: (tx: PoolClient) => Promise<T>) {
  const tx = await pool.connect();
  try {
    await tx.query("SELECT pg_advisory_lock(hashtextextended('plugins:install', 0))");
    return await work(tx);
  } finally {
    await tx.query('SELECT pg_advisory_unlock_all()').catch(() => undefined);
    tx.release();
  }
}

export async function installPlugin(options: InstallOptions) {
  await requireDockerEngine();
  const staging = await mkdtemp(join(tmpdir(), 'lavin-plugin-'));
  try {
    const trustDir = join(options.pluginsDir, TRUST_DIR);
    const policy = options.policy;
    const bundle = await verifyBundle(options.bundleDir, { trustDir, policy, staging });
    const { manifest } = bundle;
    return await locked(options.pool, async (tx) => {
      await tx.query('BEGIN');
      const done = await register(tx, options, bundle).catch(async (error: unknown) => {
        await tx.query('ROLLBACK');
        throw error;
      });
      await tx.query('COMMIT');
      const { context } = options;
      const egress = manifest.egress;
      const ui = done.ui !== null;
      const { adapters } = manifest;
      const events = manifest.events.length > 0;
      const pluginId = manifest.id;
      const squid = renderSquidConf({ pluginId, egress, ui, adapters, events, ...context });
      await writeAtomic(join(done.folder, 'squid.conf'), squid);
      const override = renderOverride(await installedPlugins(tx), context);
      await writeAtomic(join(options.pluginsDir, OVERRIDE_FILE), override);
      const { publisherKey } = bundle;
      const { version } = manifest;
      return { id: manifest.id, version, image: done.image, publisherKey, ui: done.ui };
    });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
