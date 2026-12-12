// T-520/T-521 in a real browser against real Keycloak and the CTI API, with `feature.cti.monitor`
// and `feature.cti.queues` on: a support supervisor who holds `cti.supervise.monitor` for their
// team (a tenant role) sees the queue's status and the team's live call, asks to listen in and is
// told their phone will ring; the request is recorded for the gateway. axe finds nothing.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { ctiRoutes } from '@lavin/api';
import { CATALOG, syncDefinitions } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import {
  createRealmUser,
  signIn,
  startValkey,
  startWeb,
  stopWeb,
  type RealmUser,
} from './support/web-stack.ts';

disableRyukOnWindows();
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let tenant: string;
const unit = randomUUID();
const team = randomUUID();
const supervisor: RealmUser = { username: 'sup1', password: randomBytes(12).toString('hex') };

test.describe.configure({ mode: 'serial' });

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function person(subject: string, name: string) {
  const id = await one(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source,
       business_unit_id) VALUES ($1, $2, $3, $4, 'local', $5) RETURNING id`,
    [tenant, subject, name, name === 'sup1' ? 'سرپرست' : 'مریم کارشناس', unit],
  );
  await pool.query('INSERT INTO orgs.team_member (team_id, user_id) VALUES ($1, $2)', [team, id]);
  return id;
}

async function bind(user: string, roleKey: string, roleTenant: string | null) {
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type)
     SELECT $1, 'user', $2, id, 'tenant' FROM auth.role
      WHERE tenant_id IS NOT DISTINCT FROM $3 AND key = $4`,
    [tenant, user, roleTenant, roleKey],
  );
}

async function seedCalls(supervisorId: string, agentId: string) {
  const connection = await one(
    `INSERT INTO call.pbx_connection (tenant_id, name, host, port) VALUES ($1, 'PBX', 'pbx.internal', 5038)
     RETURNING id`,
    [tenant],
  );
  for (const [user, extension] of [
    [supervisorId, '103'],
    [agentId, '101'],
  ]) {
    await pool.query(
      'INSERT INTO call.agent_extension (tenant_id, connection_id, extension, user_id) VALUES ($1, $2, $3, $4)',
      [tenant, connection, extension, user],
    );
  }
  await pool.query(
    `INSERT INTO call.call (tenant_id, connection_id, linkedid, direction, caller_number,
       callee_number, extension, agent_user_id, started_at, answered_at, version)
     VALUES ($1, $2, 'live-1', 'inbound', '+989121234567', '1000', '101', $3, now(), now(), 2)`,
    [tenant, connection, agentId],
  );
  await pool.query(
    `INSERT INTO call.queue (tenant_id, connection_id, name, skill, sync_status, members, waiting,
       observed, observed_at)
     VALUES ($1, $2, 'support', 'billing', 'synced', '[{"extension":"101","penalty":0}]', 2,
             '[{"name":"101","status":"1","paused":false}]', now())`,
    [tenant, connection],
  );
}

async function seed(subject: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
  await pool.query(
    "INSERT INTO orgs.team (tenant_id, id, business_unit_id, name) VALUES ($1, $2, $3, 'پشتیبانی')",
    [tenant, team, unit],
  );
  const supervisorId = await person(subject, supervisor.username);
  const agentId = await person(randomUUID(), 'agent1');
  await bind(supervisorId, 'support_supervisor', null);
  const role = await one(
    "INSERT INTO auth.role (tenant_id, key, name_fa) VALUES ($1, 'call_monitor', 'شنود تماس') RETURNING id",
    [tenant],
  );
  await pool.query(
    "INSERT INTO auth.role_permission (role_id, permission_key, default_scope) VALUES ($1, 'cti.supervise.monitor', 'team')",
    [role],
  );
  await bind(supervisorId, 'call_monitor', tenant);
  for (const key of ['feature.cti.monitor', 'feature.cti.queues']) {
    await pool.query(
      `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
       VALUES ($1, $2, 'prod', 'true', 1, 'active', $3)`,
      [key, tenant, supervisorId],
    );
  }
  await seedCalls(supervisorId, agentId);
}

test.beforeAll(async () => {
  test.setTimeout(900_000);
  const port = await freePort();
  base = `http://localhost:${port}`;
  [realm, valkey, database] = await Promise.all([
    startRealmStack({ LAVIN_WEB_URL: base }),
    startValkey(),
    startDatabase(),
  ]);
  pool = new pg.Pool({ ...database.app, max: 4 });
  tenant = realm.secrets.tenantId;
  await syncDefinitions(pool, CATALOG);
  await seed(await createRealmUser(realm, supervisor));
  api = await startApi(pool, realm.keycloakUrl, (audit) => [ctiRoutes({ pool, audit })]);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'supervisor' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([realm?.stop(), valkey?.container.stop(), database?.container.stop()]);
});

const hydrated = (page: Page) => page.waitForLoadState('networkidle');

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

test('a supervisor sees queues and team calls and asks to listen in', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/cti/supervisor`, realm, supervisor);
  await hydrated(page);
  await expect(page.getByRole('heading', { name: 'پایش سرپرست مرکز تماس' })).toBeVisible();
  const queues = page.getByRole('table', { name: 'صف‌ها' });
  await expect(queues.getByRole('row', { name: /support/u })).toContainText('همگام');
  const call = page.getByRole('listitem').filter({ hasText: 'مریم کارشناس' });
  await expect(call).toContainText('داخلی 101');
  await expectNoAxeViolations(page);
  await call.getByRole('button', { name: 'شنود' }).click();
  await expect(page.getByRole('status')).toContainText('درخواست شنود تماس مریم کارشناس ثبت شد', {
    timeout: 30_000,
  });
  const { rows } = await pool.query(
    'SELECT mode, status, supervisor_extension FROM call.monitor_request WHERE tenant_id = $1',
    [tenant],
  );
  expect(rows).toEqual([{ mode: 'listen', status: 'requested', supervisor_extension: '103' }]);
  await expectNoAxeViolations(page);
});
