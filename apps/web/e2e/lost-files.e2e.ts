// T-621: a page whose script or style files are lost on the way asks for them again and becomes
// ready; when a file never comes, a notice says so and offers to load the page again. The style
// guide needs no backend.
import { expect, test, type Page } from '@playwright/test';
import { loseFiles } from './support/lose-files.ts';
import { goto, untilHydrated } from './support/web-stack.ts';

const EVERY_FILE = /\/_next\/static\/.+\.(?:js|css)/u;

const ready = (page: Page) => untilHydrated(page.getByRole('button').first(), 15_000);
const notice = (page: Page) =>
  page.getByRole('alert').filter({ hasText: 'بخشی از این صفحه نرسید' });

test('a page that loses each of its files once still becomes ready', async ({ page }) => {
  const requests = await loseFiles(page, EVERY_FILE, 1);
  await goto(page, '/styleguide');
  await ready(page);
  expect(requests.size).toBeGreaterThan(5);
  expect(await page.evaluate(() => getComputedStyle(document.body).margin)).toBe('0px');
  await expect(notice(page)).toBeHidden();
});

test('a file lost before the page could listen is asked for again', async ({ page }) => {
  // The style sheet holds every inline script back; the page's own script is long lost by then.
  await page.route(/\/_next\/static\/.+\.css/u, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.continue();
  });
  const requests = await loseFiles(page, /\/styleguide\/page-[^/]+\.js/u, 1);
  await goto(page, '/styleguide');
  await ready(page);
  expect([...requests.values()]).toEqual([2]);
});

test('a file that never comes: a notice, the typed text stays, a new try works', async ({
  page,
}) => {
  const requests = await loseFiles(page, EVERY_FILE, 5);
  await goto(page, '/styleguide');
  const field = page.getByTestId('task-form').getByRole('textbox').first();
  await field.fill('متن من');
  await expect(notice(page)).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1000);
  expect([...new Set(requests.values())]).toEqual([5]);
  await expect(field).toHaveValue('متن من');
  await notice(page).getByRole('button', { name: 'تازه‌کردن صفحه' }).click();
  await ready(page);
  await expect(notice(page)).toBeHidden();
});
