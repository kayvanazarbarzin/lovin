// T-623: a page that cannot be shown says so in Persian and offers a new try, whatever broke: the
// API's answer, the API itself, the session store behind the root layout, or a script of the page
// that never comes. Before, Next's own English page came, and an API that was away read as "not
// found". T-624: so do the routes that have no page of their own (sign-in, printed short links, the
// PDF of a customer link), which left the browser's own page. The API is a stub that breaks on demand; no Keycloak or Valkey is started, which also
// makes every request with a session cookie fail in the root layout.
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import AxeBuilder from '@axe-core/playwright';
import { freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import { goto, startWeb, stopWeb, type WebInput } from './support/web-stack.ts';

const FORM = {
  title: 'ثبت‌نام',
  fields: [{ name: 'full_name', required: true }],
  consent_text: 'موافقم.',
  landing: null,
  seo: null,
};
interface Answer {
  status: number;
  body?: string;
  location?: string;
}
const WORKS: Answer = { status: 200, body: JSON.stringify(FORM) };

let answer = WORKS;
let api: Server;
let web: ChildProcess;
let base: string;
let formUrl: string;

test.beforeAll(async () => {
  test.setTimeout(200_000);
  api = createServer((_request, response) => {
    const { status, body, location } = answer;
    response.writeHead(status, {
      'content-type': 'application/json',
      ...(location && { location }),
    });
    response.end(body);
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  const port = await freePort();
  base = `http://localhost:${port}`;
  formUrl = `${base}/f/Works00001`;
  const nowhere = {
    realm: { keycloakUrl: 'http://127.0.0.1:9', secrets: { webClientSecret: 'unused' } },
    cache: { host: '127.0.0.1', port: 9, password: 'unused' },
  } as unknown as Pick<WebInput, 'realm' | 'cache'>;
  const apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  web = await startWeb({ port, base, ...nowhere, apiUrl, name: 'error-page' });
});

test.beforeEach(() => {
  answer = WORKS;
});

test.afterAll(async () => {
  api.close();
  // On Windows the server outlives a worker that does not wait for its end.
  const ended = once(web, 'exit');
  stopWeb(web);
  await ended;
});

/** The error page itself: Persian, right to left, in the look of the app, nothing of Next's. */
async function expectErrorPage(page: Page) {
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('این صفحه باز نشد');
  await expect(page.getByRole('main').getByRole('alert')).toHaveText(
    'هنگام آماده‌کردن صفحه خطایی رخ داد. کمی بعد دوباره تلاش کنید.',
  );
  await expect(page.locator('html')).toHaveAttribute('lang', 'fa');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page).toHaveTitle('این صفحه باز نشد');
  await expect(page.getByText('Application error')).toHaveCount(0);
  const font = () => page.evaluate(() => getComputedStyle(document.body).fontFamily);
  await expect.poll(font).toContain('Vazirmatn');
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((violation) => violation.id)).toEqual([]);
}

/** "Try again" once the cause is gone opens the page that was asked for. */
async function expectNewTryWorks(page: Page) {
  await page.getByRole('button', { name: 'تلاش دوباره' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('ثبت‌نام');
  await expect(page.getByRole('button', { name: 'ارسال' })).toBeVisible();
}

test('a page whose data is broken', async ({ page }) => {
  answer = { status: 200, body: '<html>a proxy page</html>' };
  expect((await goto(page, formUrl))?.status()).toBe(500);
  await expectErrorPage(page);
  answer = WORKS;
  await expectNewTryWorks(page);
});

for (const status of [429, 503])
  test(`an API that answers ${status} is not "not found"`, async ({ page }) => {
    answer = { status, body: '{}' };
    expect((await goto(page, formUrl))?.status()).toBe(500);
    await expectErrorPage(page);
    answer = WORKS;
    await expectNewTryWorks(page);
  });

test('a form nobody knows stays "not found"', async ({ page }) => {
  answer = { status: 404, body: '{}' };
  expect((await goto(page, formUrl))?.status()).toBe(404);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('این صفحه پیدا نشد');
});

test('a session store that is away, behind the root layout', async ({ page }) => {
  await page.setExtraHTTPHeaders({ cookie: '__Host-lavin-session=any' });
  expect((await goto(page, formUrl))?.status()).toBe(500);
  await expectErrorPage(page);
  await page.setExtraHTTPHeaders({});
  await expectNewTryWorks(page);
});

test('a script of the page that never comes', async ({ page }) => {
  await page.clock.install();
  const pageScript = /\/_next\/static\/chunks\/app\/f\/.+\/page-[^/]+\.js/u;
  await page.route(pageScript, (route) => route.abort('failed'));
  await goto(page, formUrl);
  // Next's loader waits two minutes for a file before it gives up.
  await expect(async () => {
    await page.clock.fastForward(10_000);
    await expect(page.getByRole('button', { name: 'تلاش دوباره' })).toBeVisible({ timeout: 200 });
  }).toPass({ timeout: 40_000, intervals: [50] });
  await expectErrorPage(page);
  await page.unroute(pageScript);
  await expectNewTryWorks(page);
});

/** The page of a route without one: the same address and status, readable without a script. */
async function expectPlainPage(page: Page, url: string, expected: [number, string, string]) {
  const [status, title, text] = expected;
  const response = await goto(page, url);
  expect(response?.status()).toBe(status);
  expect(response?.headers()['cache-control']).toBe('no-store');
  await expect(page).toHaveURL(url);
  await expect(page).toHaveTitle(title);
  await expect(page.locator('html')).toHaveAttribute('lang', 'fa');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
  await expect(page.getByText(text)).toBeVisible();
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((violation) => violation.id)).toEqual([]);
}

const LATER = ['این صفحه باز نشد', 'کمی بعد دوباره تلاش کنید.'] as const;
const UNKNOWN = ['این صفحه پیدا نشد', 'نشانی اشتباه است'] as const;
const tryAgain = (page: Page) => page.getByRole('link', { name: 'تلاش دوباره' });

test('signing in while the session store is away', async ({ page }) => {
  const url = `${base}/auth/login?returnTo=%2Fcrm%2Fleads`;
  await expectPlainPage(page, url, [503, ...LATER]);
  await tryAgain(page).click();
  await expect(page).toHaveURL(url);
});

test('coming back from the sign-in page while the session store is away', async ({ page }) => {
  await expectPlainPage(page, `${base}/auth/callback?code=x&state=y`, [503, ...LATER]);
});

test('a short link nobody knows, and one whose API is away for a moment', async ({ page }) => {
  answer = { status: 404 };
  await expectPlainPage(page, `${base}/l/Zz99Zz99`, [404, ...UNKNOWN]);
  await expect(tryAgain(page)).toHaveCount(0);
  answer = { status: 429 };
  await expectPlainPage(page, `${base}/l/Lnk0Abc1`, [429, ...LATER]);
  answer = { status: 500 };
  await expectPlainPage(page, `${base}/l/Lnk0Abc1`, [502, ...LATER]);
  answer = { status: 302, location: `${base}/styleguide` };
  await tryAgain(page).click();
  await expect(page).toHaveURL(`${base}/styleguide`);
});

test('the PDF of a customer link that ended, is unknown or cannot be read', async ({ page }) => {
  const url = `${base}/d/${randomUUID()}.${'a'.repeat(43)}/pdf`;
  answer = { status: 410 };
  await expectPlainPage(page, url, [410, 'سند فروش', 'از فروشنده پیوند تازه بخواهید']);
  await expect(tryAgain(page)).toHaveCount(0);
  answer = { status: 404 };
  await expectPlainPage(page, url, [404, ...UNKNOWN]);
  answer = { status: 429 };
  await expectPlainPage(page, url, [429, ...LATER]);
  answer = { status: 503 };
  await expectPlainPage(page, url, [502, ...LATER]);
  await expect(tryAgain(page)).toBeVisible();
  await expectPlainPage(page, `${base}/d/cut-off/pdf`, [404, ...UNKNOWN]);
});
