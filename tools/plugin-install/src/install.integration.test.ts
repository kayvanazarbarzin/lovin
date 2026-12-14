// @integration — T-545: the real cosign CLI (pinned image) signs a bundle the offline check accepts;
// a real image (pinned alpine, `docker save`) goes through installPlugin end to end: loaded under its
// tag at the signed digest, recorded in conf.plugin, the override passes `docker compose config`,
// a reinstall keeps the client key and UI port, and the real Squid parses the generated squid.conf
// (with the UI reverse proxy, T-547, and the adapter reverse proxy, T-548); slots without
// `--ui-origin` are refused. While a
// tenant has it enabled, a reinstall that drops a granted permission or replaces the key is refused.
import { execFile } from 'node:child_process';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { migrate } from '@lavin/db-migrate';
import {
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BUNDLE, verifyBundle } from './bundle.ts';
import { installPlugin, OVERRIDE_FILE, TRUST_DIR } from './install.ts';
import { publicJwk } from './keys.ts';
import { testPublisher, trustPublisher, writeBundle } from './test-bundle.ts';

disableRyukOnWindows();
const run = promisify(execFile);
const COSIGN =
  'ghcr.io/sigstore/cosign/cosign:v3.1.5@sha256:191099139868a6cd02abae63f2919e0915dcaa7bcc22bda6fbd11fd0dd5599e7';
const ALPINE =
  'alpine:3.20@sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc';
const PROXY_DIR = resolve(import.meta.dirname, '../../../infra/compose/plugin-proxy');
const policy = { allow: ['MIT', 'Apache-2.0'], devExceptions: [] };
const context = {
  tenantId: '00000000-0000-4000-8000-000000000001',
  apiUrl: 'http://host.docker.internal:3001',
  issuer: 'http://host.docker.internal:8080/realms/lavin',
  channelUrl: 'http://host.docker.internal:3000',
};

let database: LavinDatabase;
let pool: pg.Pool;
const temporary: string[] = [];

async function tempDir(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

beforeAll(async () => {
  database = await startLavinDatabase();
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool(database.app);
});

afterAll(async () => {
  for (const image of ['lavin-plugin/acme--lead-sync:1.0.0', 'lavin-plugin-proxy:test'])
    await run('docker', ['image', 'rm', '--force', image]).catch(() => undefined);
  await pool?.end();
  await database?.container.stop();
  await Promise.all(temporary.map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * `docker save` of the pinned alpine, extracted; returns the linux/amd64 manifest digest. The
 * containerd image store saves the multi-platform index; the classic store (Linux CI) saves only
 * the pulled platform's manifest, without a platform field.
 */
async function savedAlpine(layout: string) {
  await run('docker', ['pull', '--quiet', ALPINE]);
  const saved = await tempDir('lavin-alpine-');
  await run('docker', ['save', '-o', join(saved, 'alpine.tar'), ALPINE]);
  await mkdir(layout, { recursive: true });
  // A relative archive name: GNU tar reads `C:\…` as a remote host.
  await run('tar', ['-x', '-f', 'alpine.tar', '-C', layout], { cwd: saved });
  const present = new Set(await readdir(join(layout, 'blobs', 'sha256')));
  const blob = async (digest: string) =>
    JSON.parse(await readFile(join(layout, 'blobs', 'sha256', digest.slice(7)), 'utf8'));
  const index = JSON.parse(await readFile(join(layout, 'index.json'), 'utf8'));
  const top = await blob(index.manifests[0].digest);
  const entries: { digest: string; platform?: { architecture?: string } }[] | undefined =
    top.manifests;
  const own = entries
    ? entries.find(
        (entry) => entry.platform?.architecture === 'amd64' && present.has(entry.digest.slice(7)),
      )
    : index.manifests[0];
  if (!own) throw new Error('no amd64 alpine manifest in the saved image');
  return own.digest;
}

/** A tenant that enabled acme.lead-sync with `permissions` (what the panel's approval writes). */
async function enableFor(tenantId: string, permissions: string[]) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'in-use', 'x')", [
    tenantId,
  ]);
  const role = await pool.query<{ id: string }>(
    "INSERT INTO auth.role (tenant_id, key, name_fa) VALUES ($1, 'service.plugin.acme.lead-sync', 'x') RETURNING id",
    [tenantId],
  );
  const [requester, approver] = [crypto.randomUUID(), crypto.randomUUID()];
  await pool.query(
    `INSERT INTO conf.plugin_tenant (tenant_id, plugin_id, enabled, plugin_version, permissions,
       scope_type, client_id, role_id, requested_by, approved_by, changed_by)
     VALUES ($1, 'acme.lead-sync', true, '1.0.0', $2, 'tenant', $3, $4, $5, $6, $6)`,
    [
      tenantId,
      permissions,
      `plugin.acme.lead-sync.${tenantId}`,
      role.rows[0]?.id,
      requester,
      approver,
    ],
  );
}

// As this user on Linux, so the runner can read what cosign writes (it writes files 0600); Docker
// Desktop maps any user onto the Windows folder.
const hostUser = process.getuid && process.getgid ? `${process.getuid()}:${process.getgid()}` : '0';
const cosign = (dir: string, args: string[]) =>
  run('docker', [
    'run',
    '--rm',
    '-u',
    hostUser,
    '--network',
    'none',
    '-e',
    'COSIGN_PASSWORD=',
    '-v',
    `${dir}:/w`,
    '-w',
    '/w',
    COSIGN,
    ...args,
  ]);

describe('cosign compatibility', () => {
  it('verifies a bundle signed offline by the cosign CLI', async () => {
    const publisher = testPublisher();
    const bundle = await writeBundle({ publisher, signed: false });
    temporary.push(bundle.dir);
    const keys = await tempDir('lavin-cosign-');
    await cosign(keys, ['generate-key-pair']);
    await copyFile(join(bundle.dir, BUNDLE.manifest), join(keys, BUNDLE.manifest));
    const offline = ['--use-signing-config=false', '--tlog-upload=false', '--yes'];
    await cosign(keys, [
      'sign-blob',
      '--key',
      'cosign.key',
      ...offline,
      '--bundle',
      BUNDLE.signature,
      BUNDLE.manifest,
    ]);
    await copyFile(join(keys, BUNDLE.signature), join(bundle.dir, BUNDLE.signature));
    const trustDir = await tempDir('lavin-trust-');
    await mkdir(join(trustDir, 'acme'));
    await copyFile(join(keys, 'cosign.pub'), join(trustDir, 'acme', 'cosign.pub'));
    const staging = await tempDir('lavin-staging-');
    const verified = await verifyBundle(bundle.dir, { trustDir, policy, staging });
    expect(verified.manifest.id).toBe('acme.lead-sync');
  });
});

describe('installPlugin', () => {
  it('loads, records and wires a verified plugin', async () => {
    const composeDir = await tempDir('lavin-compose-');
    const pluginsDir = join(composeDir, 'plugins');
    const publisher = testPublisher();
    await trustPublisher(join(pluginsDir, TRUST_DIR), publisher);
    const slots = {
      slots: ['lead.panel', 'nav.entry'],
      adapters: { channel: { capabilities: ['text', 'webhook'] }, pbx: { capabilities: [] } },
      events: ['lead.created.v1'], // T-546: the same port also forwards /events/v1
    };
    const bundle = await writeBundle({ publisher, image: savedAlpine, manifest: slots });
    temporary.push(bundle.dir);
    const options = { bundleDir: bundle.dir, pluginsDir, policy, pool, context };
    await expect(installPlugin(options)).rejects.toThrow(/UI_ORIGIN_REQUIRED/);
    const uiOrigin = 'https://acme.plugins.example.ir';
    const installed = await installPlugin({ ...options, uiOrigin });
    expect(installed.ui).toEqual({ origin: uiOrigin, port: 9101 });
    expect(installed.image).toBe('lavin-plugin/acme--lead-sync:1.0.0');
    const { stdout } = await run('docker', [
      'image',
      'inspect',
      '--format',
      '{{.Id}}',
      installed.image,
    ]);
    const digest = bundle.manifest.image.digest;
    const { rows } = await pool.query('SELECT * FROM conf.plugin WHERE id = $1', [
      'acme.lead-sync',
    ]);
    expect(rows[0]).toMatchObject({
      image_digest: digest,
      publisher: 'acme',
      license: 'Apache-2.0',
      ui_origin: uiOrigin,
      ui_port: 9101,
    });
    expect(stdout.trim()).toMatch(/^sha256:[0-9a-f]{64}$/); // installPlugin checked it is signed
    const key = await readFile(join(pluginsDir, 'acme.lead-sync', 'client-key.pem'), 'utf8');
    expect(rows[0].client_jwk).toEqual(publicJwk(key));

    await mkdir(join(composeDir, 'plugin-proxy'));
    await copyFile(join(PROXY_DIR, 'Dockerfile'), join(composeDir, 'plugin-proxy', 'Dockerfile'));
    await writeFile(join(composeDir, 'base.json'), JSON.stringify({ networks: { edge: {} } }));
    const files = ['-f', join(composeDir, 'base.json'), '-f', join(pluginsDir, OVERRIDE_FILE)];
    await run('docker', [
      'compose',
      '--project-name',
      'lavin-plugin-test',
      ...files,
      '--profile',
      'plugins',
      'config',
      '--quiet',
    ]);

    await installPlugin({ ...options, uiOrigin });
    const again = await pool.query('SELECT client_jwk, ui_port FROM conf.plugin WHERE id = $1', [
      'acme.lead-sync',
    ]);
    expect(again.rows[0]).toEqual({ client_jwk: rows[0].client_jwk, ui_port: 9101 });

    await run('docker', ['build', '--quiet', '-t', 'lavin-plugin-proxy:test', PROXY_DIR]);
    const conf = join(pluginsDir, 'acme.lead-sync', 'squid.conf');
    expect(await readFile(conf, 'utf8')).toContain(
      'acl adapter_path urlpath_regex ^/adapter/v1/ ^/events/v1$',
    );
    const sandbox = [
      '--read-only',
      '--cap-drop',
      'ALL',
      '--tmpfs',
      '/run/squid',
      '--tmpfs',
      '/tmp',
    ];
    await run('docker', [
      'run',
      '--rm',
      ...sandbox,
      '-v',
      `${conf}:/etc/squid/squid.conf:ro`,
      'lavin-plugin-proxy:test',
      '-k',
      'parse',
    ]);
  });

  it('refuses a reinstall that changes what an enabled tenant approved', async () => {
    const pluginsDir = join(await tempDir('lavin-compose-'), 'plugins');
    const publisher = testPublisher();
    await trustPublisher(join(pluginsDir, TRUST_DIR), publisher);
    const first = await writeBundle({
      publisher,
      image: savedAlpine,
      manifest: { permissions: ['crm.lead.view', 'crm.lead.edit'] },
    });
    temporary.push(first.dir);
    const options = { pluginsDir, policy, pool, context };
    await installPlugin({ ...options, bundleDir: first.dir });
    await enableFor('00000000-0000-4000-8000-000000000002', ['crm.lead.edit']);
    const narrower = await writeBundle({ publisher, image: savedAlpine });
    temporary.push(narrower.dir);
    await expect(installPlugin({ ...options, bundleDir: narrower.dir })).rejects.toMatchObject({
      code: 'PLUGIN_IN_USE',
    });
    const keyFile = join(pluginsDir, 'acme.lead-sync', 'client-key.pem');
    await unlink(keyFile);
    await expect(installPlugin({ ...options, bundleDir: first.dir })).rejects.toMatchObject({
      code: 'PLUGIN_IN_USE',
    });
    await expect(readFile(keyFile)).rejects.toMatchObject({ code: 'ENOENT' });
    const { rows } = await pool.query('SELECT manifest FROM conf.plugin WHERE id = $1', [
      'acme.lead-sync',
    ]);
    expect(rows[0].manifest.permissions).toEqual(['crm.lead.view', 'crm.lead.edit']);
  });
});
