// T-618: a page of the browser tests survives script and style files lost on the way, as when the
// other worker's containers change the runner's addresses. Here the first request for every file is
// dropped on purpose; the style guide needs no backend.
import { expect, test, type Page } from '@playwright/test';
import { goto, untilHydrated } from './support/web-stack.ts';

/** Drops the first `times` requests for each script and style file; returns the requests per file. */
async function loseFiles(page: Page, times: number) {
  const requests = new Map<string, number>();
  await page.route(/\/_next\/static\/.+\.(?:js|css)/u, async (route) => {
    const url = route.request().url();
    const count = (requests.get(url) ?? 0) + 1;
    requests.set(url, count);
    await (count > times ? route.continue() : route.abort('failed'));
  });
  return requests;
}

test('a page that loses each of its files once still becomes ready', async ({ page }) => {
  const requests = await loseFiles(page, 1);
  await goto(page, '/styleguide');
  await untilHydrated(page.getByRole('button').first());
  expect(requests.size).toBeGreaterThan(5);
  expect(await page.evaluate(() => getComputedStyle(document.body).margin)).toBe('0px');
});

test('a file that never comes is asked for four times and then given up', async ({ page }) => {
  const requests = await loseFiles(page, Infinity);
  await goto(page, '/styleguide');
  const counts = () => [...new Set(requests.values())];
  await expect.poll(counts, { timeout: 15_000 }).toEqual([4]);
  await page.waitForTimeout(1000);
  expect(counts()).toEqual([4]);
});
