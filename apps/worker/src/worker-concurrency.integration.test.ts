// @integration — T-529 worker concurrency (KPI-06, PRD §13 operations): a system admin changes
// `ops.worker_concurrency` through the admin settings API (audited with its history); the export
// job's loop, already running, runs that many steps side by side from its next round, and back to
// one after the next change — without a restart. A role without the deploy permission is refused.
import { loadAccess } from '@lavin/authz';
import { buildApp, createAuditStore, createTokenVerifier, settingsRoutes } from '@lavin/api';
import {
  CATALOG,
  kekFromBytes,
  readWorkerConcurrency,
  syncDefinitions,
  WORKER_CONCURRENCY_KEY,
} from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  startLavinDatabase,
  type TestPerson,
} from '@lavin/test-kit';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startLoop } from './loop.ts';
import { migrateAndSeedMatrix } from './test-support/notify.ts';

disableRyukOnWindows();
const tenant = randomUUID();
let database: Awaited<ReturnType<typeof startLavinDatabase>>;
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
const people = {} as Record<'admin' | 'agent', TestPerson>;

beforeAll(async () => {
  database = await startLavinDatabase();
  await migrateAndSeedMatrix(database.migrator);
  pool = new pg.Pool(database.app);
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'wc', 'کارگر')", [tenant]);
  await syncDefinitions(pool, CATALOG);
  const issuer = await createTestIssuer();
  people.admin = await createPerson(pool, issuer, { tenantId: tenant, role: 'system_admin' });
  people.agent = await createPerson(pool, issuer, { tenantId: tenant, role: 'sales_agent' });
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [
      settingsRoutes({ pool, audit, kek: kekFromBytes(Buffer.alloc(32, 7)), definitions: CATALOG }),
    ],
  });
}, 900_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await database?.container.stop();
});

const change = (who: TestPerson, value: object, version: number) =>
  app.inject({
    method: 'PUT',
    url: `/api/v1/admin/settings/${WORKER_CONCURRENCY_KEY}`,
    headers: { ...who.headers, 'if-match': `"${version}"` },
    payload: { value },
  });

/** A job whose steps each take 150 ms; records how many ran at once in each round. */
function exportJob() {
  const widths: number[] = [];
  let running = 0;
  let widest = 0;
  const loop = startLoop({
    idleMs: 50,
    parallel: async () => {
      if (widest > 0) widths.push(widest);
      widest = 0;
      return (await readWorkerConcurrency(pool)).export;
    },
    step: async () => {
      running += 1;
      widest = Math.max(widest, running);
      await new Promise((resolve) => setTimeout(resolve, 150));
      running -= 1;
      return true;
    },
    report: () => undefined,
  });
  return { widths, loop };
}

describe('T-529 worker concurrency', () => {
  it('a change applies on the next round without a restart and is audited', async () => {
    const job = exportJob();
    await vi.waitFor(() => expect(job.widths.length).toBeGreaterThanOrEqual(2));
    expect(new Set(job.widths)).toEqual(new Set([1]));

    expect((await change(people.agent, { render: 1, export: 3 }, 0)).statusCode).toBe(403);
    const raised = await change(people.admin, { render: 1, export: 3 }, 0);
    expect(raised.statusCode).toBe(200);
    await vi.waitFor(() => expect(job.widths.at(-1)).toBe(3), { timeout: 5_000 });

    expect((await change(people.admin, { render: 1, export: 1 }, 1)).statusCode).toBe(200);
    const seen = job.widths.length;
    await vi.waitFor(() => expect(job.widths.slice(seen + 1)).toContain(1), { timeout: 5_000 });
    expect(job.widths.slice(seen + 1).every((width) => width === 1)).toBe(true);
    await job.loop.stop();

    const { rows } = await pool.query<{ actor_id: string; action: string }>(
      `SELECT actor_id, action FROM logs.audit_event
        WHERE tenant_id = $1 AND entity_type = 'setting' AND entity_id = $2 AND outcome = 'success'`,
      [tenant, WORKER_CONCURRENCY_KEY],
    );
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(new Set(rows.map((row) => `${row.actor_id} ${row.action}`))).toEqual(
      new Set([`${people.admin.id} admin.settings.change`]),
    );
    const history = await app.inject({
      url: `/api/v1/admin/settings/${WORKER_CONCURRENCY_KEY}/versions`,
      headers: people.admin.headers,
    });
    expect(history.json()).toHaveLength(2);
  });
});
