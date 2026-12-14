// T-550 in a real browser against real Keycloak: a support agent finds their case under the
// «پرونده‌ها» nav entry, opens it (fields, SLA due, the plugin's `case.panel` frame with the case as
// its context) and closes it with a resolution; a case outside the agent's scope shows the
// forbidden page and no plugin frame. axe finds nothing on the list or the case page.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import AxeBuilder from '@axe-core/playwright';
import { contextKeys, pluginClientId, pluginRoutes, supportRoutes } from '@lavin/api';
import { kekFromBytes } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import { addPerson, seedOrganization, type Organization } from './support/crm-stack.ts';
import {
  createRealmUser,
  signIn,
  startValkey,
  startWeb,
  stopWeb,
  type RealmUser,
} from './support/web-stack.ts';

disableRyukOnWindows();
const PLUGIN = 'acme.case-notes';
const NAME = 'یادداشت‌های پرونده';
const FRAME = `iframe[title="صفحهٔ افزونهٔ ${NAME}"]`;
const kek = kekFromBytes(randomBytes(32));
const mine = { id: randomUUID(), title: 'شکایت از تأخیر ارسال' };
const theirs = { id: randomUUID(), title: 'پروندهٔ تیم دیگر' };
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let pages: Server;
let base: string;
let origin: string;
let org: Organization;
const agent: RealmUser = { username: 'agent1', password: randomBytes(12).toString('hex') };
const other: RealmUser = { username: 'agent2', password: randomBytes(12).toString('hex') };

test.describe.configure({ mode: 'serial' });

// The plugin's case panel: it asks Lavin (at its origin) for its context until an answer comes and
// shows the slot and record. A slot page is part of a Lavin page: no <main>, starts at h2.
const slotPage = (lavin: string) => `<!doctype html><html lang="fa" dir="rtl"><head>
<meta charset="utf-8"><title>یادداشت‌ها</title></head><body><h2>یادداشت‌های پرونده</h2>
<p id="context">…</p><script>
let answered = false;
const ask = () => {
  if (answered) return;
  const channel = new MessageChannel();
  channel.port1.onmessage = ({ data }) => {
    if (data?.type !== 'lavin.plugin.context') return;
    answered = true;
    document.getElementById('context').textContent = data.slot + ' ' + data.record.type + ':' + data.record.id;
  };
  window.parent.postMessage({ type: 'lavin.plugin.ready' }, ${JSON.stringify(lavin)}, [channel.port2]);
};
ask(); setInterval(ask, 300);
</script></body></html>`;

async function startPages(lavin: string) {
  const server = createServer((request, response) => {
    const known = request.url === '/slots/case.panel';
    response.writeHead(known ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    response.end(known ? slotPage(lavin) : '');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return server;
}

/** The plugin, with its pages at `origin`, enabled for the tenant with case view. */
async function enablePlugin(approverId: string) {
  const manifest = { name: NAME, permissions: ['support.case.view'], slots: ['case.panel'] };
  await pool.query(
    `INSERT INTO conf.plugin (id, version, publisher, publisher_key, image_digest, license, manifest,
                              client_jwk, ui_origin, ui_port)
     VALUES ($1, '1.0.0', 'acme', $2, $2, 'MIT', $3, '{}', $4, 9102)`,
    [PLUGIN, `sha256:${'e'.repeat(64)}`, JSON.stringify(manifest), origin],
  );
  const role = await pool.query<{ id: string }>(
    "INSERT INTO auth.role (tenant_id, key, name_fa) VALUES ($1, $2, 'افزونه') RETURNING id",
    [org.tenant, `service.plugin.${PLUGIN}`],
  );
  await pool.query(
    `INSERT INTO conf.plugin_tenant (tenant_id, plugin_id, enabled, plugin_version, permissions,
                                     scope_type, client_id, role_id, requested_by, approved_by, changed_by)
     VALUES ($1, $2, true, '1.0.0', '{support.case.view}', 'tenant', $3, $4, $5, $6, $6)`,
    [
      org.tenant,
      PLUGIN,
      pluginClientId(PLUGIN, org.tenant),
      role.rows[0]?.id,
      randomUUID(),
      approverId,
    ],
  );
}

/** A case of `team` assigned to `assignee`, due in two hours. */
async function addCase(item: { id: string; title: string }, assignee: string, team: string) {
  await pool.query(
    `INSERT INTO care.ticket (id, tenant_id, title, source, status, assignee_id, team_id,
                              business_unit_id, severity, sla_due_at)
     VALUES ($1, $2, $3, 'phone', 'assigned', $4, $5, $6, 'high', now() + interval '2 hours')`,
    [item.id, org.tenant, item.title, assignee, team, org.unit],
  );
}

test.beforeAll(async () => {
  test.setTimeout(900_000);
  const port = await freePort();
  base = `http://localhost:${port}`;
  pages = await startPages(base);
  origin = `http://127.0.0.1:${(pages.address() as AddressInfo).port}`;
  [realm, valkey, database] = await Promise.all([
    startRealmStack({ LAVIN_WEB_URL: base }),
    startValkey(),
    startDatabase(),
  ]);
  pool = new pg.Pool({ ...database.app, max: 4 });
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    supportRoutes({ pool, audit }),
    pluginRoutes({ pool, audit, directory: null, ui: { keys: contextKeys(pool, kek), crm: null } }),
  ]);
  org = await seedOrganization(pool, realm.secrets.tenantId);
  const person = async (user: RealmUser, team: string) =>
    addPerson(pool, org, {
      subject: await createRealmUser(realm, user),
      username: user.username,
      role: 'support_agent',
      team,
    });
  const agentId = await person(agent, org.teamA);
  const otherId = await person(other, org.teamB);
  await addCase(mine, agentId, org.teamA);
  await addCase(theirs, otherId, org.teamB);
  await enablePlugin(agentId);
  web = await startWeb({
    port,
    base,
    realm,
    cache: valkey,
    apiUrl: api.url,
    name: 'support-cases',
  });
});

test.afterAll(async () => {
  stopWeb(web);
  pages?.close();
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

const hydrated = (page: Page) => page.waitForLoadState('networkidle');

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  const found = results.violations.map((entry) => ({
    id: entry.id,
    nodes: entry.nodes.map((node) => node.target.join(' ')),
  }));
  expect(found).toEqual([]);
}

test('an agent opens their case from the nav entry and sees its plugin panel', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/`, realm, agent);
  await hydrated(page);
  await page.getByRole('navigation').getByRole('link', { name: 'پرونده‌ها' }).click();
  await page.waitForURL(`${base}/support/cases`);
  await hydrated(page);
  await expect(page.getByRole('link', { name: mine.title })).toBeVisible();
  await expect(page.getByRole('link', { name: theirs.title })).toHaveCount(0);
  await expectNoAxeViolations(page);
  await page.getByRole('link', { name: mine.title }).click();
  await page.waitForURL(`${base}/support/cases/${mine.id}`);
  await hydrated(page);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(mine.title);
  const fields = page.locator('dl');
  await expect(fields).toContainText('واگذارشده');
  await expect(fields).toContainText('شما');
  await expect(fields).toContainText('زیاد');
  await page.locator(FRAME).scrollIntoViewIfNeeded();
  await expect(page.frameLocator(FRAME).locator('#context')).toHaveText(
    `case.panel case:${mine.id}`,
  );
  await expectNoAxeViolations(page);
});

test('the agent closes the case with a resolution', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, `${base}/support/cases/${mine.id}`, realm, agent);
  await hydrated(page);
  const form = page.getByRole('form', { name: 'بستن پرونده' });
  await form.getByLabel('نتیجهٔ رسیدگی').fill('کالا دوباره ارسال شد.');
  await form.getByRole('button', { name: 'بستن پرونده' }).click();
  await expect(page.locator('dl')).toContainText('کالا دوباره ارسال شد.');
  await expect(page.locator('dl')).toContainText('بسته');
  await expect(page.getByRole('form', { name: 'بستن پرونده' })).toHaveCount(0);
});

test('a case outside the agent’s scope shows the forbidden page and no plugin frame', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page, `${base}/support/cases/${theirs.id}`, realm, agent);
  await hydrated(page);
  await expect(page.getByTestId('forbidden')).toBeVisible();
  await expect(page.locator('iframe')).toHaveCount(0);
  await expectNoAxeViolations(page);
});
