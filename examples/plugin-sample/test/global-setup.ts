// One stack for the sample's integration and sandbox tests (T-549): a migrated Lavin database
// with one tenant and its plugin keys (the real `contextKeys`), the stand-in Lavin on the host,
// the signed sample installed and its containers up. Tests reach it through `inject('sample')`.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contextKeys } from '@lavin/api';
import { migrate } from '@lavin/db-migrate';
import { kekFromBytes } from '@lavin/settings';
import {
  disableRyukOnWindows,
  freePort,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
} from '@lavin/test-kit';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import {
  composeArgs,
  composeDown,
  composeUp,
  installSample,
  waitForSample,
  writeComposeFiles,
  type StackPorts,
} from './stack.ts';
import { startStandIn } from './stand-in.ts';

export interface SampleStack {
  database: pg.ClientConfig;
  kek: string;
  tenantId: string;
  clientId: string;
  caseId: string;
  caseTitle: string;
  ports: StackPorts;
  uiUrl: string;
  adapterUrl: string;
  standInUrl: string;
  compose: string[];
}

declare module 'vitest' {
  export interface ProvidedContext {
    sample: SampleStack;
  }
}

const TENANT = '00000000-0000-4000-8000-000000000049';
const CASE = { id: randomUUID(), number: 1042, title: 'چاپگر طبقه‌ی دوم', status: 'open' };

async function freePorts(): Promise<StackPorts> {
  return {
    api: await freePort(),
    issuer: await freePort(),
    channel: await freePort(),
    host: await freePort(),
    adapter: await freePort(),
  };
}

async function lavinDatabase(kek: Buffer) {
  const database = await startLavinDatabase();
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  const pool = new pg.Pool(database.app);
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'sample', 'نمونه')", [
    TENANT,
  ]);
  const keys = contextKeys(pool, kekFromBytes(kek));
  await keys.jwks(TENANT); // both keys made here, before any test loads them
  return { database, pool, keys };
}

type Cleanup = () => Promise<unknown>;

interface Running {
  pool: pg.Pool;
  keys: ReturnType<typeof contextKeys>;
  ports: StackPorts;
  composeDir: string;
  cleanup: Cleanup[];
}

/** Install, the stand-in Lavin, `compose up`; each step registers its own cleanup first. */
async function startPlugin(running: Running) {
  const { pool, ports, composeDir, cleanup } = running;
  const sample = await installSample({ pool, tenantId: TENANT, ports, composeDir });
  cleanup.push(() => rm(sample.bundleDir, { recursive: true, force: true }));
  const { rows } = await pool.query('SELECT client_jwk FROM conf.plugin WHERE id = $1', [
    'lavin.sample',
  ]);
  const clientId = `plugin.lavin.sample.${TENANT}`;
  const standIn = await startStandIn({
    apiPort: ports.api,
    issuerPort: ports.issuer,
    clientId,
    clientJwk: rows[0].client_jwk,
    issuer: sample.context.issuer,
    jwks: () => running.keys.jwks(TENANT),
    cases: { [CASE.id]: CASE },
  });
  cleanup.push(() => standIn.stop());
  await writeComposeFiles(composeDir, ports);
  cleanup.push(() => composeDown(composeDir));
  await composeUp(composeDir);
  const uiUrl = `http://127.0.0.1:${sample.installed.ui?.port}`;
  await waitForSample(`${uiUrl}/slots/case.panel`);
  return { clientId, uiUrl };
}

export default async function setup(project: TestProject) {
  disableRyukOnWindows();
  const kek = randomBytes(32);
  const { database, pool, keys } = await lavinDatabase(kek);
  const composeDir = await mkdtemp(join(tmpdir(), 'lavin-sample-'));
  const ports = await freePorts();
  const cleanup: Cleanup[] = [
    () => rm(composeDir, { recursive: true, force: true }),
    () => database.container.stop(),
    () => pool.end(),
  ];
  const teardown = async () => {
    for (const step of cleanup.reverse()) await step().catch(() => undefined);
  };
  try {
    const { clientId, uiUrl } = await startPlugin({ pool, keys, ports, composeDir, cleanup });
    project.provide('sample', {
      database: database.app,
      kek: kek.toString('base64'),
      tenantId: TENANT,
      clientId,
      caseId: CASE.id,
      caseTitle: CASE.title,
      ports,
      uiUrl,
      adapterUrl: `http://127.0.0.1:${ports.adapter}`,
      standInUrl: `http://127.0.0.1:${ports.api}`,
      compose: composeArgs(composeDir),
    });
  } catch (error) {
    await teardown();
    throw error;
  }
  return teardown;
}
