// T-623: a page that cannot be shown says so in Persian and offers a new try, whatever broke: the
// API's answer, the API itself, the session store behind the root layout, or a script of the page
// that never comes. Before, Next's own English page came, and an API that was away read as "not
// found". The API is a stub that breaks on demand; no Keycloak or Valkey is started, which also
// makes every request with a session cookie fail in the root layout.
import type { ChildProcess } from 'node:child_process';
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
const WORKS = { status: 200, body: JSON.stringify(FORM) };

let answer = WORKS;
let api: Server;
let web: ChildProcess;
let formUrl: string;

test.beforeAll(async () => {
  test.setTimeout(200_000);
  api = createServer((_request, response) => {
    response.writeHead(answer.status, { 'content-type': 'application/json' });
    response.end(answer.body);
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  const port = await freePort();
  const base = `http://localhost:${port}`;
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
