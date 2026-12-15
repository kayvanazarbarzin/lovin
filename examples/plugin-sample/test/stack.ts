// The sample's stack for its tests (T-549): the image built from this folder and saved as an OCI
// layout, a bundle signed with a test publisher key, `installPlugin` (the code behind
// `pnpm plugin:install`, with the real licence policy), then `docker compose up` of the generated
// override next to stand-ins of Lavin's own services on their real networks (data, edge, app,
// meet, phone) and a listener on the Docker host, so the sandbox tests have something to miss.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { installPlugin, OVERRIDE_FILE, TRUST_DIR } from '@lavin/plugin-install/install';
import { testPublisher, trustPublisher, writeBundle } from '@lavin/plugin-install/test-bundle';
import type pg from 'pg';

export const run = promisify(execFile);
const SAMPLE_DIR = resolve(import.meta.dirname, '..');
const REPO = resolve(SAMPLE_DIR, '../..');
export const PROJECT = 'lavin-sample-test';
export const PLUGIN_SERVICE = 'plugin-lavin--sample';
export const PROXY_SERVICE = 'plugin-lavin--sample-proxy';
export const ALPINE =
  'alpine:3.20@sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc';
const BUILD_TAG = 'lavin-plugin-sample:test';
export const UI_ORIGIN = 'http://localhost:9101';
export const WEB_ORIGIN = 'http://localhost:3000';
/** Extra egress for the sandbox test; the published sample declares none. */
export const TEST_EGRESS = 'example.com';

/** Lavin's services by their compose names, ports and networks (infra/compose). */
export const STAND_INS: Record<string, { port: number; networks: string[] }> = {
  postgres: { port: 5432, networks: ['data'] },
  valkey: { port: 6379, networks: ['data'] },
  nats: { port: 4222, networks: ['data'] },
  seaweedfs: { port: 8333, networks: ['data'] },
  keycloak: { port: 8080, networks: ['edge', 'app', 'data'] },
  'jitsi-web': { port: 443, networks: ['edge', 'meet'] },
  'jitsi-prosody': { port: 5280, networks: ['meet'] },
  'asterisk-a': { port: 5038, networks: ['phone'] },
};

export interface StackPorts {
  api: number;
  issuer: number;
  channel: number;
  /** A listener on the Docker host itself (network_mode: host). */
  host: number;
  /** The proxy's adapter port, published for the tests in place of Lavin's gateways. */
  adapter: number;
}

/** `docker save` of the sample, extracted; the linux/amd64 manifest digest (both image stores). */
async function savedSample(layout: string) {
  await run('docker', ['build', '--quiet', '-t', BUILD_TAG, SAMPLE_DIR], { timeout: 600_000 });
  await mkdir(layout, { recursive: true });
  const archive = `lavin-sample-${randomBytes(6).toString('hex')}.tar`;
  await run('docker', ['save', '-o', join(tmpdir(), archive), BUILD_TAG]);
  // A relative archive name: GNU tar reads `C:\…` as a remote host.
  await run('tar', ['-x', '-f', archive, '-C', layout], { cwd: tmpdir() });
  await rm(join(tmpdir(), archive), { force: true });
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
  if (!own) throw new Error('no amd64 manifest in the saved sample image');
  return own.digest as string;
}

export interface InstallInput {
  pool: pg.Pool;
  tenantId: string;
  ports: StackPorts;
  composeDir: string;
}

export async function installSample(input: InstallInput) {
  const pluginsDir = join(input.composeDir, 'plugins');
  const publisher = testPublisher('lavin');
  await trustPublisher(join(pluginsDir, TRUST_DIR), publisher);
  const manifest = JSON.parse(await readFile(join(SAMPLE_DIR, 'lavin-plugin.json'), 'utf8'));
  const sbom = await readFile(join(SAMPLE_DIR, 'sbom.cdx.json'), 'utf8');
  const bundle = await writeBundle({
    publisher,
    manifest: { ...manifest, egress: [TEST_EGRESS] },
    sbom,
    image: savedSample,
  });
  const policyFile = join(REPO, 'docs/compliance/license-policy.json');
  const host = 'http://host.docker.internal';
  const context = {
    tenantId: input.tenantId,
    apiUrl: `${host}:${input.ports.api}`,
    issuer: `${host}:${input.ports.issuer}/realms/lavin`,
    channelUrl: `${host}:${input.ports.channel}`,
    webOrigin: WEB_ORIGIN,
  };
  const installed = await installPlugin({
    bundleDir: bundle.dir,
    pluginsDir,
    policy: JSON.parse(await readFile(policyFile, 'utf8')),
    pool: input.pool,
    context,
    uiOrigin: UI_ORIGIN,
  });
  return { installed, bundleDir: bundle.dir, context };
}

const standIn = (port: number, networks: string[]) => ({
  image: ALPINE,
  command: ['nc', '-lk', '-p', String(port), '-e', '/bin/echo', 'stand-in'],
  networks,
  // What each real service holds; the plugin's environment must never contain it.
  environment: { STAND_IN_SECRET: randomBytes(16).toString('hex') },
});

/** base.json (Lavin's networks and stand-ins) and test.json (the adapter port published). */
export async function writeComposeFiles(composeDir: string, ports: StackPorts) {
  const services: Record<string, unknown> = {
    'docker-host': {
      image: ALPINE,
      network_mode: 'host',
      command: ['nc', '-lk', '-p', String(ports.host), '-e', '/bin/echo', 'docker-host'],
    },
  };
  for (const [name, spec] of Object.entries(STAND_INS))
    services[name] = standIn(spec.port, spec.networks);
  const networks = { edge: {}, app: {}, data: {}, meet: {}, phone: {} };
  await writeFile(join(composeDir, 'base.json'), JSON.stringify({ services, networks }, null, 2));
  const published = { ports: [`127.0.0.1:${ports.adapter}:3130`] };
  const test = { services: { [PROXY_SERVICE]: published } };
  await writeFile(join(composeDir, 'test.json'), JSON.stringify(test, null, 2));
  await mkdir(join(composeDir, 'plugin-proxy'), { recursive: true });
  const proxyDockerfile = join(REPO, 'infra/compose/plugin-proxy/Dockerfile');
  await copyFile(proxyDockerfile, join(composeDir, 'plugin-proxy', 'Dockerfile'));
}

/** `docker compose` arguments for this stack: project, the three files, the plugins profile. */
export const composeArgs = (composeDir: string) => [
  'compose',
  '--project-name',
  PROJECT,
  '-f',
  join(composeDir, 'base.json'),
  '-f',
  join(composeDir, 'plugins', OVERRIDE_FILE),
  '-f',
  join(composeDir, 'test.json'),
  '--profile',
  'plugins',
];

export async function composeUp(composeDir: string) {
  await run('docker', ['pull', '--quiet', ALPINE]);
  await run('docker', [...composeArgs(composeDir), 'up', '-d', '--build', '--wait'], {
    timeout: 600_000,
  });
}

export async function composeDown(composeDir: string) {
  await run('docker', [...composeArgs(composeDir), 'down', '--volumes', '--remove-orphans']);
  for (const image of ['lavin-plugin/lavin--sample:0.1.0', BUILD_TAG])
    await run('docker', ['image', 'rm', '--force', image]).catch(() => undefined);
}

/** Until the sample answers through its proxy (Squid and the plugin both up). */
export async function waitForSample(url: string) {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const status = await fetch(url, { signal: AbortSignal.timeout(5_000) })
      .then((response) => response.status)
      .catch(() => 0);
    if (status === 200) return;
    if (Date.now() > deadline) throw new Error(`the sample did not answer on ${url}: ${status}`);
    await new Promise((done) => setTimeout(done, 1_000));
  }
}
