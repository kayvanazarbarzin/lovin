// NFR-005 (T-416): Core Web Vitals of the busiest pages — inbox, board, campaign, dashboard and
// draft — on a production build (`next build` + `next start`) against real Keycloak and the API
// in-process, under the NFR-005 test network (vitals.ts). Each page is loaded LOADS times in a
// fresh page after one warm-up load, with one typical interaction (for INP); the 75th percentile
// of each metric is checked against the budget and written to test-results/web-vitals.{json,md}.
import type { ChildProcess } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import {
  analyticsRoutes,
  contentRoutes,
  inboxRoutes,
  marketingRoutes,
  tasksRoutes,
} from '@lavin/api';
import { CATALOG, syncDefinitions } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { flowableClient } from '@lavin/workflow-facade';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import {
  BUDGET,
  collectVitals,
  p75,
  readVitals,
  TEST_NETWORK,
  throttle,
  type Metric,
  type Vitals,
} from './support/vitals.ts';
import * as data from './support/vitals-seed.ts';
import {
  breakGlassSubject,
  signIn,
  startValkey,
  startWebProduction,
  stopWeb,
} from './support/web-stack.ts';

disableRyukOnWindows();
const LOADS = 5;
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;

interface Target {
  name: string;
  path: string;
  /** Visible when the page has rendered its data. */
  ready: (page: Page) => ReturnType<Page['locator']>;
  /** One typical interaction, measured as INP. */
  interact: (page: Page) => Promise<void>;
}
const targets: Target[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(1_200_000);
  const port = await freePort();
  base = `http://localhost:${port}`;
  [realm, valkey, database] = await Promise.all([
    startRealmStack({ LAVIN_WEB_URL: base }),
    startValkey(),
    startDatabase(),
  ]);
  pool = new pg.Pool({ ...database.app, max: 8 });
  await syncDefinitions(pool, CATALOG);
  // Reads only: the board never asks the engine on these pages.
  const engine = flowableClient({ baseUrl: 'http://127.0.0.1:9', username: 'x', password: 'x' });
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    inboxRoutes({ pool, audit }),
    tasksRoutes({ pool, audit, engine }),
    analyticsRoutes({ pool, audit }),
    contentRoutes({ pool, audit }),
    marketingRoutes({ pool, audit, webUrl: base }),
  ]);
  const org = await data.seedOrg(pool, {
    tenant: realm.secrets.tenantId,
    subject: await breakGlassSubject(realm),
  });
  const board = await data.seedBoard(pool, org);
  await data.seedConversations(pool, org);
  await data.seedLeads(pool, org);
  const campaign = await data.seedCampaign(pool, org);
  const draft = await data.seedDraft(pool, org);
  targets.push(...pagesOf({ board, campaign, draft }));
  web = await startWebProduction({
    port,
    base,
    realm,
    cache: valkey,
    apiUrl: api.url,
    name: 'vitals',
  });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

function pagesOf(ids: { board: string; campaign: string; draft: string }): Target[] {
  return [
    {
      name: 'inbox',
      path: '/inbox',
      ready: (page) => page.getByTestId('conversation-item').first(),
      interact: (page) => page.getByTestId('conversation-item').nth(1).click(),
    },
    {
      name: 'board',
      path: `/tasks/boards/${ids.board}`,
      ready: (page) => page.getByTestId('task-card').first(),
      interact: (page) => page.getByTestId('task-card').first().click(),
    },
    {
      name: 'campaign',
      path: `/marketing/campaigns/${ids.campaign}`,
      ready: (page) => page.getByRole('heading', { name: 'کمپین بهار' }),
      interact: (page) => page.getByLabel(/مقصد انتشار/).pressSequentially('@lavin_news'),
    },
    {
      name: 'dashboard',
      path: '/analytics',
      ready: (page) => page.getByTestId('kpi-leads'),
      interact: (page) => page.getByRole('combobox', { name: 'کانال', exact: true }).click(),
    },
    {
      name: 'draft',
      path: `/content/drafts/${ids.draft}`,
      ready: (page) => page.getByTestId('draft-preview'),
      interact: (page) => page.getByRole('textbox').first().pressSequentially(' نوروز'),
    },
  ];
}

async function measure(context: BrowserContext, target: Target): Promise<Vitals> {
  const page = await context.newPage();
  await collectVitals(page);
  await throttle(page);
  await page.goto(`${base}${target.path}`);
  await expect(target.ready(page)).toBeVisible({ timeout: 60_000 });
  // Inbox and board keep an SSE stream open, so `networkidle` never comes: wait for the load
  // event and give hydration a moment before the interaction.
  await page.waitForLoadState('load');
  await page.waitForTimeout(1_500);
  await target.interact(page);
  await page.waitForTimeout(1_000); // the interaction's next paint and the observers' callbacks
  const vitals = await readVitals(page);
  await page.close();
  return vitals;
}

test('Core Web Vitals p75 of the selected pages within the NFR-005 budget', async ({ page }) => {
  test.setTimeout(1_200_000);
  await signIn(page, `${base}/inbox`, realm);
  const results: Record<string, { loads: Vitals[]; p75: Vitals }> = {};
  for (const target of targets) {
    await measure(page.context(), target); // warm-up: server caches and the first compile
    const loads: Vitals[] = [];
    for (let n = 0; n < LOADS; n += 1) loads.push(await measure(page.context(), target));
    const metric = (name: Metric) => p75(loads.map((load) => load[name]));
    results[target.name] = {
      loads,
      p75: { lcp: metric('lcp'), inp: metric('inp'), cls: metric('cls') },
    };
  }
  await report(results);
  for (const [name, result] of Object.entries(results)) {
    for (const metric of Object.keys(BUDGET) as Metric[]) {
      const value = result.p75[metric];
      expect.soft(value, `${name} ${metric} p75 reported`).not.toBeNull();
      expect.soft(value ?? Infinity, `${name} ${metric} p75`).toBeLessThan(BUDGET[metric]);
    }
  }
});

async function report(results: Record<string, { loads: Vitals[]; p75: Vitals }>) {
  const cell = (metric: Metric, value: number | null) =>
    value === null
      ? 'n/a'
      : `${metric === 'cls' ? value.toFixed(3) : Math.round(value)}${value < BUDGET[metric] ? '' : ' ✗'}`;
  const lines = [
    `# NFR-005 web vitals — ${new Date().toISOString()}`,
    '',
    `Network: ${TEST_NETWORK.name}; production build; ${LOADS} loads per page after a warm-up; p75.`,
    '',
    '| Page | LCP ms (< 2500) | INP ms (< 200) | CLS (< 0.1) |',
    '|---|---|---|---|',
    ...Object.entries(results).map(
      ([name, result]) =>
        `| ${name} | ${cell('lcp', result.p75.lcp)} | ${cell('inp', result.p75.inp)} | ${cell('cls', result.p75.cls)} |`,
    ),
    '',
  ];
  await mkdir('test-results', { recursive: true });
  await writeFile('test-results/web-vitals.md', lines.join('\n'));
  await writeFile('test-results/web-vitals.json', JSON.stringify(results, null, 2));
}
