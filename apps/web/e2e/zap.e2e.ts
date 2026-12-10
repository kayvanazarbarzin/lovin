// T-417 (NFR-008): OWASP ZAP baseline scans — spider and passive rules, no attack — of the web app's
// production build (signed out: the root's login redirect and the public styleguide) and of every
// operation of docs/api/openapi.yaml against the Core API with all its modules (unauthenticated:
// the guard's answers, headers and error bodies). ZAP 2.17.1 (Apache-2.0) runs as a test container
// pinned by digest (owner decision 2026-12-10). Reports go to test-results/zap/; any High alert
// fails the test, the rest is listed in test-results/zap/summary.md for triage.
import type { ChildProcess } from 'node:child_process';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { CATALOG, syncDefinitions } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startDatabase } from './support/api-stack.ts';
import { startScanApi } from './support/scan-api.ts';
import { startWebProduction, startValkey, stopWeb } from './support/web-stack.ts';
import { runZap, summarize, type ZapReport } from './support/zap.ts';

disableRyukOnWindows();
const WORK = resolve('test-results/zap');
let realm: RealmStack;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startScanApi>>;
let web: ChildProcess;
let webPort: number;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(1_200_000);
  webPort = await freePort();
  const base = `http://localhost:${webPort}`;
  [realm, valkey, database] = await Promise.all([
    startRealmStack({ LAVIN_WEB_URL: base }),
    startValkey(),
    startDatabase(),
  ]);
  pool = new pg.Pool({ ...database.app, max: 8 });
  await syncDefinitions(pool, CATALOG);
  api = await startScanApi(pool, realm.keycloakUrl);
  web = await startWebProduction({
    port: webPort,
    base,
    realm,
    cache: valkey,
    apiUrl: api.url,
    name: 'zap',
  });
  await mkdir(WORK, { recursive: true });
  await chmod(WORK, 0o777); // the ZAP image runs as user zap
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

/** The API's own document (the contract, as `pnpm openapi:diff` keeps it) with the scanned API as
 * its only server, for zap-api-scan.py. */
async function writeDefinition() {
  const document = api.app.swagger() as unknown as Record<string, unknown>;
  const server = `http://host.docker.internal:${api.port}/api/v1`;
  await writeFile(
    resolve(WORK, 'openapi.json'),
    JSON.stringify({ ...document, servers: [{ url: server }] }),
  );
}

test('ZAP baseline finds no High alert on the web app and the API', async () => {
  test.setTimeout(1_800_000);
  await writeDefinition();
  const web = `http://host.docker.internal:${webPort}`;
  const scans: [name: string, command: string[]][] = [
    ['web-root', ['zap-baseline.py', '-t', `${web}/`, '-m', '2']],
    ['web-styleguide', ['zap-baseline.py', '-t', `${web}/styleguide`, '-m', '2']],
    ['api', ['zap-api-scan.py', '-t', '/zap/wrk/openapi.json', '-f', 'openapi', '-S']],
  ];
  const reports: Record<string, ZapReport> = {};
  for (const [name, command] of scans) reports[name] = await runZap(WORK, name, command);
  const summary = summarize(reports);
  await writeFile(resolve(WORK, 'summary.md'), summary.markdown);
  expect(summary.high, summary.markdown).toEqual([]);
});
