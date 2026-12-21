// T-343 smoke in a real browser against real Keycloak and the API: shell, settings, inbox, boards
// and content pages in English and Persian. Each page gets `lang`/`dir` of the user's language and
// its title in that language; in English no interface text (shell navigation, headings, labels,
// table headers, buttons, options) is Persian. axe finds nothing on any page in either language.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { contentRoutes, inboxRoutes, settingsRoutes, tasksRoutes } from '@lavin/api';
import { t, type Locale, type MessageKey } from '@lavin/i18n';
import { CATALOG, kekFromBytes, syncDefinitions } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { flowableClient } from '@lavin/workflow-facade';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import {
  breakGlassSubject,
  goto,
  signIn,
  startValkey,
  startWeb,
  stopWeb,
} from './support/web-stack.ts';

disableRyukOnWindows();
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
const board = randomUUID();

// Moves are not part of this smoke, so the engine is never called; nothing listens there.
const idleEngine = () =>
  flowableClient({ baseUrl: 'http://127.0.0.1:9/flowable-rest', username: 'x', password: 'x' });

/** Tenant, break-glass as super_admin (language chosen per test) and one board with columns. */
async function seed(tenant: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'E2E')", [tenant]);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, 'breakglass', 'breakglass', 'local') RETURNING id`,
    [tenant, await breakGlassSubject(realm)],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = 'super_admin'`,
    [tenant, rows[0]?.id],
  );
  await syncDefinitions(pool, CATALOG);
  await pool.query(
    `INSERT INTO task.board (id, tenant_id, key, name, swimlane_by)
     VALUES ($1, $2, 'content', 'Content board', 'none')`,
    [board, tenant],
  );
  for (const [position, key] of ['awaiting', 'published'].entries())
    await pool.query(
      `INSERT INTO task.board_column (board_id, key, name, position, wip_limit)
       VALUES ($1, $2, $3, $4, 5)`,
      [board, key, key === 'awaiting' ? 'Awaiting' : 'Published', position],
    );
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
  pool = new pg.Pool({ ...database.app, max: 6 });
  const kek = kekFromBytes(randomBytes(32));
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    settingsRoutes({ pool, audit, kek, definitions: CATALOG }),
    inboxRoutes({ pool, audit }),
    tasksRoutes({ pool, audit, engine: idleEngine() }),
    contentRoutes({ pool, audit }),
  ]);
  await seed(realm.secrets.tenantId);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'locale-pages' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

/** Page path and the message key of its `<h1>` (null: the heading is data, here the board name). */
const PAGES: [string, MessageKey | null][] = [
  ['/', 'home.title'],
  ['/admin/settings', 'settings.title'],
  ['/admin/settings/org.locale', null],
  ['/inbox', 'inbox.title'],
  ['/tasks/boards', 'tasks.boards.title'],
  [`/tasks/boards/${board}`, null],
  ['/content/brands', 'brand.title'],
  ['/content/briefs', 'brief.title'],
  ['/content/ideas', 'idea.title'],
  ['/content/assets', 'asset.title'],
];

/** Interface text of the shell navigation and the page (data cells and free text left out). */
const INTERFACE =
  'nav a, main h1, main h2, main h3, main th, main label, main button, main legend, main option';

async function expectPage(page: Page, path: string, heading: MessageKey | null, locale: Locale) {
  await goto(page, `${base}${path}`);
  await page.waitForLoadState('networkidle');
  await expect(page.locator('html')).toHaveAttribute('lang', locale);
  await expect(page.locator('html')).toHaveAttribute('dir', locale === 'fa' ? 'rtl' : 'ltr');
  const title = page.getByRole('heading', { level: 1 });
  await expect(title).toHaveText(heading ? t(heading, {}, locale) : /\S/u);
  if (locale === 'en') {
    const texts = await page.locator(INTERFACE).allInnerTexts();
    expect(texts.filter((text) => /[؀-ۿ]/u.test(text))).toEqual([]);
  }
  // The title is streamed with the page metadata; axe reports `document-title` until it arrives.
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => `${path}: ${entry.id}`)).toEqual([]);
}

for (const locale of ['en', 'fa'] as const) {
  test(`pages in ${locale}`, async ({ page }) => {
    test.setTimeout(600_000);
    await pool.query('UPDATE orgs.user_profile SET ui_locale = $1', [locale]);
    await signIn(page, `${base}/`, realm);
    for (const [path, heading] of PAGES) await expectPage(page, path, heading, locale);
  });
}
