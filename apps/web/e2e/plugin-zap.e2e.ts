// T-549 (ADR-012): OWASP ZAP active scans of what the plugin work added. The Core API's plugin
// operations (admin enable and approval, slot frames, context keys, plugin drivers, the channel
// accounts and PBX connections that plugins drive) with every module mounted, scanned with a token
// of a tenant admin holding every permission (a test issuer, as the security sweep uses), so the
// attacks reach the handlers. And the sample plugin (examples/plugin-sample): its slot pages and its
// adapter and event port. Same pinned ZAP as T-417 (`pnpm --filter @lavin/web test:zap`); any High
// or Medium alert fails. Reports: test-results/zap/plugin-*.
import { execFile } from 'node:child_process';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { buildApp, contractModules, createAuditStore, createTokenVerifier } from '@lavin/api';
import { loadAccess } from '@lavin/authz';
import { CATALOG, kekFromBytes, syncDefinitions } from '@lavin/settings';
import { createPerson, createTestIssuer, disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { startDatabase } from './support/api-stack.ts';
import { runZap, summarize, type ZapReport } from './support/zap.ts';

disableRyukOnWindows();
const run = promisify(execFile);
const WORK = resolve('test-results/zap');
const REPO = resolve(import.meta.dirname, '../../..');
const SAMPLE_DIR = resolve(REPO, 'examples/plugin-sample');
const SAMPLE_TAG = 'lavin-plugin-sample:zap';
const SCANNED = [
  /^\/admin\/plugins/,
  /^\/plugins\//,
  /^\/channels\/plugin-drivers$/,
  /^\/cti\/plugin-drivers$/,
  /^\/channels\/accounts/,
  /^\/cti\/connections/,
];

let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startPluginApi>>;
let sample: StartedTestContainer;
let keyDir: string;

test.describe.configure({ mode: 'serial' });

/** A tenant, an admin with every permission of the matrix, and one installed plugin driver. */
async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  const tenantId = randomUUID();
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'zap', 'زپ')", [tenantId]);
  await pool.query(
    "INSERT INTO auth.role (tenant_id, key, name_fa, is_template) VALUES (NULL, 'zap_all', 'همه', true)",
  );
  await pool.query(
    `INSERT INTO auth.role_permission (role_id, permission_key, effect, default_scope)
     SELECT r.id, p.key, 'allow', 'tenant' FROM auth.role r CROSS JOIN auth.permission p
      WHERE r.tenant_id IS NULL AND r.key = 'zap_all'`,
  );
  const manifest = {
    id: 'acme.driver',
    name: 'Driver',
    permissions: ['support.case.view'],
    adapters: { channel: { capabilities: ['text'] }, pbx: { capabilities: ['originate'] } },
  };
  await pool.query(
    `INSERT INTO conf.plugin (id, version, publisher, publisher_key, image_digest, license,
                              manifest, client_jwk)
     VALUES ('acme.driver', '1.0.0', 'acme', $1, $1, 'MIT', $2, '{}')`,
    [`sha256:${'c'.repeat(64)}`, JSON.stringify(manifest)],
  );
  return createPerson(pool, issuer, { tenantId, role: 'zap_all' });
}

async function startPluginApi() {
  const issuer = await createTestIssuer();
  const audit = createAuditStore(pool);
  const app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    features: { enabled: async () => true },
    modules: contractModules({
      pool,
      audit,
      kek: kekFromBytes(randomBytes(32)),
      unreachableEngines: true,
    }),
  });
  await app.listen({ host: '0.0.0.0', port: 0 });
  const port = (app.server.address() as AddressInfo).port;
  return { app, port, admin: await seed(issuer) };
}

/** The sample's image with a throwaway client key; Lavin's API is unreachable (none is needed). */
async function startSample() {
  await run('docker', ['build', '--quiet', '-t', SAMPLE_TAG, SAMPLE_DIR], { timeout: 600_000 });
  keyDir = await mkdtemp(join(tmpdir(), 'lavin-zap-key-'));
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const keyFile = join(keyDir, 'client-key.pem');
  await writeFile(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o644 });
  const [ui, adapter] = [await freePort(), await freePort()];
  sample = await new GenericContainer(SAMPLE_TAG)
    .withEnvironment({
      LAVIN_PLUGIN_ID: 'lavin.sample',
      LAVIN_CLIENT_ID: `plugin.lavin.sample.${randomUUID()}`,
      LAVIN_API_URL: 'http://127.0.0.1:9',
      LAVIN_OIDC_ISSUER: 'http://127.0.0.1:9/realms/lavin',
      LAVIN_CLIENT_KEY_FILE: '/run/secrets/client_key',
      LAVIN_UI_ORIGIN: `http://host.docker.internal:${ui}`,
      LAVIN_WEB_ORIGIN: 'http://localhost:3000',
    })
    .withBindMounts([{ source: keyFile, target: '/run/secrets/client_key', mode: 'ro' }])
    .withExposedPorts({ container: 8080, host: ui }, { container: 8081, host: adapter })
    .withWaitStrategy(Wait.forLogMessage(/pages on :8080/))
    .start();
  return { ui, adapter };
}

test.beforeAll(async () => {
  test.setTimeout(1_200_000);
  database = await startDatabase();
  pool = new pg.Pool({ ...database.app, max: 8 });
  await syncDefinitions(pool, CATALOG);
  api = await startPluginApi();
  await mkdir(WORK, { recursive: true });
  await chmod(WORK, 0o777); // the ZAP image runs as user zap
});

test.afterAll(async () => {
  await sample?.stop();
  await run('docker', ['image', 'rm', '--force', SAMPLE_TAG]).catch(() => undefined);
  if (keyDir) await rm(keyDir, { recursive: true, force: true });
  await api?.app.close();
  await pool?.end();
  await database?.container.stop();
});

/** The API's own document cut to the plugin operations, with the scanned API as its server. */
async function writeDefinition() {
  const document = api.app.swagger() as unknown as { paths: Record<string, unknown> };
  const paths = Object.fromEntries(
    Object.entries(document.paths).filter(([path]) => SCANNED.some((rule) => rule.test(path))),
  );
  const server = `http://host.docker.internal:${api.port}/api/v1`;
  const cut = { ...document, paths, servers: [{ url: server }] };
  await writeFile(resolve(WORK, 'plugin-openapi.json'), JSON.stringify(cut));
  return Object.keys(paths).length;
}

/** The adapter contract with the sample as its server (unsigned calls: the refusals are scanned). */
async function writeAdapterDefinition(port: number) {
  const contract = await readFile(resolve(REPO, 'docs/api/plugin-adapter.yaml'), 'utf8');
  const servers = `servers:\n  - url: http://host.docker.internal:${port}\n`;
  const local = contract.replace(/^servers:\n(?:[ ].*\n)+/m, servers);
  if (local === contract) throw new Error('plugin-adapter.yaml: no servers block to replace');
  await writeFile(resolve(WORK, 'plugin-adapter.yaml'), local);
}

/**
 * "HTTP Only Site" on the sample pages is the test setup, not the plugin: here the scanner reaches
 * the proxy's plain-HTTP UI port, while a deployment serves plugin pages only through the operator's
 * TLS reverse proxy on an https `--ui-origin` (ADR-012; the installer refuses http except localhost).
 */
const ACCEPTED = ['plugin-sample-pages: HTTP Only Site (10106)'];

test('ZAP active scans find no High or Medium alert on the plugin endpoints', async () => {
  test.setTimeout(3_600_000);
  expect(await writeDefinition()).toBeGreaterThanOrEqual(10);
  const ports = await startSample();
  await writeAdapterDefinition(ports.adapter);
  const pages = `http://host.docker.internal:${ports.ui}`;
  const auth = { ZAP_AUTH_HEADER_VALUE: api.admin.headers.authorization };
  const reports: Record<string, ZapReport> = {
    'plugin-api': await runZap(
      WORK,
      'plugin-api',
      ['zap-api-scan.py', '-t', '/zap/wrk/plugin-openapi.json', '-f', 'openapi'],
      auth,
    ),
    'plugin-sample-pages': await runZap(WORK, 'plugin-sample-pages', [
      'zap-full-scan.py',
      '-t',
      `${pages}/slots/case.panel`,
      '-m',
      '2',
    ]),
    'plugin-sample-adapter': await runZap(WORK, 'plugin-sample-adapter', [
      'zap-api-scan.py',
      '-t',
      '/zap/wrk/plugin-adapter.yaml',
      '-f',
      'openapi',
    ]),
  };
  const summary = summarize(reports);
  await writeFile(resolve(WORK, 'plugin-summary.md'), summary.markdown);
  const failing = [...summary.high, ...summary.medium].filter((alert) => !ACCEPTED.includes(alert));
  expect(failing, summary.markdown).toEqual([]);
});
