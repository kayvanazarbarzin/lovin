// T-547 in a real browser against real Keycloak and real Corteza: a plugin enabled for the tenant
// shows its page on a lead in a sandboxed frame from its own origin (a local page server). The
// manager who owns the lead gets the frame and a context token that verifies against the tenant's
// JWKS; a manager of another team gets the forbidden page and no frame. Inside the frame Lavin's
// DOM, cookies and storage are out of reach; a ready message from the Lavin window itself or from
// another frame gets no answer. The plugin's nav entry opens its own page. axe finds nothing.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import AxeBuilder from '@axe-core/playwright';
import { contextKeys, pluginClientId, pluginRoutes } from '@lavin/api';
import { kekFromBytes } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import { createLocalJWKSet, jwtVerify } from 'jose';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startDatabase } from './support/api-stack.ts';
import {
  addPerson,
  seedOrganization,
  startCrmApi,
  type Organization,
} from './support/crm-stack.ts';
import {
  createRealmUser,
  openNavGroup,
  type RealmUser,
  signIn,
  startValkey,
  startWeb,
  stopWeb,
} from './support/web-stack.ts';

disableRyukOnWindows();
const PLUGIN = 'acme.lead-notes';
const NAME = 'یادداشت‌های سرنخ';
const kek = kekFromBytes(randomBytes(32));
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let backend: Awaited<ReturnType<typeof startCrmApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let pages: Server;
let base: string;
let origin: string;
let org: Organization;
let managerId: string;
let leadId: string;
const manager: RealmUser = { username: 'manager1', password: randomBytes(12).toString('hex') };
const stranger: RealmUser = { username: 'manager2', password: randomBytes(12).toString('hex') };

test.describe.configure({ mode: 'serial' });

// The plugin's page: it probes what the sandbox lets it reach, asks Lavin (at its origin) for its
// context with a port of its own until an answer comes, and shows how many answers came. A slot
// page is part of a Lavin page, so it has no <main> and starts at h2 (axe: landmark-unique).
// /forge is another frame asking with its own port: it reports whether anything answered.
const ASK = `const ready = (onAnswer) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = (event) => onAnswer(event.data);
  window.parent.postMessage({ type: 'lavin.plugin.ready' }, LAVIN, [channel.port2]);
};`;
const slotPage = (lavin: string) => `<!doctype html><html lang="fa" dir="rtl"><head>
<meta charset="utf-8"><title>یادداشت‌ها</title></head><body><h2>یادداشت‌ها</h2>
<p id="probe">…</p><p id="context" data-token="">۰</p><script>
const LAVIN = ${JSON.stringify(lavin)};
${ASK}
const probe = (name, read) => { try { read(); return name + ':open'; } catch (error) { return name + ':' + error.name; } };
document.getElementById('probe').textContent = [
  probe('dom', () => window.parent.document.body.innerHTML),
  probe('cookie', () => document.cookie),
  probe('storage', () => window.localStorage.length),
].join(' ');
let answers = 0;
const show = (data) => {
  if (data?.type !== 'lavin.plugin.context') return;
  answers += 1;
  const { slot, record, locale, dir, token } = data;
  const shown = document.getElementById('context');
  shown.textContent = [answers, slot, record ? record.type + ':' + record.id : 'none', locale, dir].join(' ');
  shown.dataset.token = token;
};
const ask = () => { if (answers === 0) ready(show); };
ask(); setInterval(ask, 300);
</script></body></html>`;
const forgePage = (lavin: string) => `<!doctype html><html lang="fa"><head><meta charset="utf-8">
<title>جعل</title></head><body><p id="forged">…</p><script>
const LAVIN = ${JSON.stringify(lavin)};
${ASK}
let answered = false;
ready(() => { answered = true; });
setTimeout(() => { document.getElementById('forged').textContent = answered ? 'answered' : 'silent'; }, 1500);
</script></body></html>`;

async function startPages(lavin: string) {
  const server = createServer((request, response) => {
    const body = request.url === '/forge' ? forgePage(lavin) : slotPage(lavin);
    const known = request.url === '/forge' || request.url?.startsWith('/slots/');
    response.writeHead(known ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    response.end(known ? body : '');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return server;
}

/** The plugin, installed with its pages at `origin` and enabled for the tenant with lead view. */
async function enablePlugin() {
  const manifest = {
    name: NAME,
    permissions: ['crm.lead.view'],
    slots: ['lead.panel', 'nav.entry'],
  };
  await pool.query(
    `INSERT INTO conf.plugin (id, version, publisher, publisher_key, image_digest, license, manifest,
                              client_jwk, ui_origin, ui_port)
     VALUES ($1, '1.0.0', 'acme', $2, $2, 'MIT', $3, '{}', $4, 9101)`,
    [PLUGIN, `sha256:${'d'.repeat(64)}`, JSON.stringify(manifest), origin],
  );
  const role = await pool.query<{ id: string }>(
    "INSERT INTO auth.role (tenant_id, key, name_fa) VALUES ($1, $2, 'افزونه') RETURNING id",
    [org.tenant, `service.plugin.${PLUGIN}`],
  );
  await pool.query(
    `INSERT INTO conf.plugin_tenant (tenant_id, plugin_id, enabled, plugin_version, permissions,
                                     scope_type, client_id, role_id, requested_by, approved_by, changed_by)
     VALUES ($1, $2, true, '1.0.0', '{crm.lead.view}', 'tenant', $3, $4, $5, $6, $6)`,
    [
      org.tenant,
      PLUGIN,
      pluginClientId(PLUGIN, org.tenant),
      role.rows[0]?.id,
      randomUUID(),
      managerId,
    ],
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
  backend = await startCrmApi(pool, realm.keycloakUrl, ({ audit, crm }) => [
    pluginRoutes({ pool, audit, directory: null, ui: { keys: contextKeys(pool, kek), crm } }),
  ]);
  org = await seedOrganization(pool, realm.secrets.tenantId);
  managerId = await addPerson(pool, org, {
    subject: await createRealmUser(realm, manager),
    username: manager.username,
    role: 'sales_manager',
    team: org.teamA,
  });
  await addPerson(pool, org, {
    subject: await createRealmUser(realm, stranger),
    username: stranger.username,
    role: 'sales_manager',
    team: org.teamB,
  });
  await enablePlugin();
  const name = 'plugin-slots';
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: backend.api.url, name });
});

test.afterAll(async () => {
  stopWeb(web);
  pages?.close();
  await backend?.api.app.close();
  await pool?.end();
  await Promise.all([
    database?.container.stop(),
    backend?.corteza.stop(),
    realm?.stop(),
    valkey?.container.stop(),
  ]);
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

async function enterLead(page: Page) {
  await page.goto(`${base}/crm/leads/new`);
  await hydrated(page);
  await page.getByLabel('نام و نام خانوادگی', { exact: true }).fill('سارا کریمی');
  await page.getByLabel('تلفن', { exact: true }).fill('09121112233');
  await page.getByRole('button', { name: 'ایجاد', exact: true }).click();
  await page.waitForURL(/\/crm\/leads\/[0-9a-f-]{36}$/u);
  await hydrated(page);
  return new URL(page.url()).pathname.split('/').at(-1) ?? '';
}

async function verifyContext(token: string) {
  const keys = createLocalJWKSet(await contextKeys(pool, kek).jwks(org.tenant));
  const audience = pluginClientId(PLUGIN, org.tenant);
  return (await jwtVerify(token, keys, { audience, issuer: 'urn:lavin:plugin-context' })).payload;
}

test('the lead panel frames the plugin page, sandboxed, with a verifiable context', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/leads`, realm, manager);
  await hydrated(page);
  leadId = await enterLead(page);
  const csp = page.locator('head meta[http-equiv="Content-Security-Policy"]');
  await expect(csp).toHaveAttribute('content', `frame-src 'self' ${origin}`);
  const frameElement = page.locator(`iframe[title="صفحهٔ افزونهٔ ${NAME}"]`);
  await frameElement.scrollIntoViewIfNeeded();
  await expect(frameElement).toHaveAttribute('sandbox', 'allow-scripts allow-forms');
  await expect(frameElement).toHaveAttribute('src', `${origin}/slots/lead.panel`);
  const frame = page.frameLocator(`iframe[title="صفحهٔ افزونهٔ ${NAME}"]`);
  const context = frame.locator('#context');
  await expect(context).toHaveText(`1 lead.panel lead:${leadId} fa rtl`);
  await expect(frame.locator('#probe')).toHaveText(
    'dom:SecurityError cookie:SecurityError storage:SecurityError',
  );
  const payload = await verifyContext((await context.getAttribute('data-token')) ?? '');
  expect(payload).toMatchObject({
    sub: managerId,
    slot: 'lead.panel',
    record: { type: 'lead', id: leadId },
  });
  await expectNoAxeViolations(page);
});

test('a ready message from Lavin’s own window or from another frame gets no answer', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page, `${base}/crm/leads/${leadId}`, realm, manager);
  await hydrated(page);
  const frame = page.frameLocator(`iframe[title="صفحهٔ افزونهٔ ${NAME}"]`);
  await page.locator(`iframe[title="صفحهٔ افزونهٔ ${NAME}"]`).scrollIntoViewIfNeeded();
  await expect(frame.locator('#context')).toHaveText(/^1 lead\.panel/u);
  const answered = await page.evaluate(
    () =>
      new Promise<boolean>((done) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => done(true);
        const ready = { type: 'lavin.plugin.ready' };
        window.postMessage(ready, window.location.origin, [channel.port2]);
        setTimeout(() => done(false), 1_000);
      }),
  );
  expect(answered).toBe(false);
  await page.evaluate((src) => {
    const forged = document.createElement('iframe');
    forged.title = 'forged';
    forged.src = src;
    document.body.append(forged);
  }, `${origin}/forge`);
  await expect(page.frameLocator('iframe[title="forged"]').locator('#forged')).toHaveText('silent');
  await expect(frame.locator('#context')).toHaveText(/^1 lead\.panel/u);
});

test('a manager of another team gets the forbidden page and no frame', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, `${base}/crm/leads/${leadId}`, realm, stranger);
  await hydrated(page);
  await expect(page.getByTestId('forbidden')).toBeVisible();
  await expect(page.locator('iframe')).toHaveCount(0);
});

test('the nav entry opens the plugin’s own page', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, `${base}/crm/leads`, realm, manager);
  await hydrated(page);
  await openNavGroup(page, 'افزونه‌ها');
  await page.getByRole('navigation').getByRole('link', { name: NAME }).click();
  await page.waitForURL(`${base}/plugins/${PLUGIN}`);
  await expect(page.getByRole('heading', { level: 1, name: NAME })).toBeVisible();
  const frame = page.frameLocator(`iframe[title="صفحهٔ افزونهٔ ${NAME}"]`);
  await expect(frame.locator('#context')).toHaveText('1 nav.entry none fa rtl');
  await expectNoAxeViolations(page);
});
