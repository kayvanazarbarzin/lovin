// AT-11 (T-016): Persian text, Persian digits and English links render in the correct visual order
// in a table, a card and the calendar; axe finds no serious or critical violation.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { goto } from './support/web-stack.ts';

/** Left edge (px) of the first occurrence of `text` inside the element with `data-testid`. */
async function leftOf(page: Page, testId: string, text: string): Promise<number> {
  return page.evaluate(
    ({ testId, text }) => {
      const root = document.querySelector(`[data-testid="${testId}"]`);
      if (!root) throw new Error(`no ${testId}`);
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const index = node.textContent?.indexOf(text) ?? -1;
        if (index < 0) continue;
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + text.length);
        return range.getBoundingClientRect().left;
      }
      throw new Error(`"${text}" not found in ${testId}`);
    },
    { testId, text },
  );
}

test.beforeEach(async ({ page }) => {
  await goto(page, '/styleguide');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.evaluate(() => document.fonts.ready);
});

test('table: columns run right to left, link and amount keep their own order', async ({ page }) => {
  const name = await leftOf(page, 'table', 'شرکت آلفا');
  const link = await leftOf(page, 'table', 'https://alpha.example');
  const amount = await leftOf(page, 'table', '۱٬۲۵۰٬۰۰۰');
  expect(name).toBeGreaterThan(link);
  expect(link).toBeGreaterThan(amount);
  expect(await leftOf(page, 'table', 'https')).toBeLessThan(await leftOf(page, 'table', 'example'));
  expect(await leftOf(page, 'table', '۱٬')).toBeLessThan(await leftOf(page, 'table', '۲۵۰'));
});

test('card: Persian sentence runs right to left around an isolated English link', async ({
  page,
}) => {
  const order = await leftOf(page, 'card', 'سفارش');
  const link = await leftOf(page, 'card', 'Lavin Docs');
  const done = await leftOf(page, 'card', 'ثبت شد');
  expect(order).toBeGreaterThan(link);
  expect(link).toBeGreaterThan(done);
  expect(await leftOf(page, 'card', 'Lavin')).toBeLessThan(await leftOf(page, 'card', 'Docs'));
  expect(await leftOf(page, 'card', '۱')).toBeLessThan(await leftOf(page, 'card', '۳'));
});

test('calendar: Jalali month, Persian times and a mixed event title in order', async ({ page }) => {
  await expect(page.getByTestId('calendar')).toContainText('فروردین ۱۴۰۴');
  // The title starts with a Latin word, so its isolated run is left-to-right.
  const demo = await leftOf(page, 'calendar', 'Demo');
  const acme = await leftOf(page, 'calendar', 'Acme');
  expect(demo).toBeLessThan(acme);
  expect(await leftOf(page, 'calendar', '۱۰:')).toBeLessThan(await leftOf(page, 'calendar', ':۰۰'));
});

test('settings editor: fields from the definition, Jalali history, approve and rollback', async ({
  page,
}) => {
  const setting = page.getByTestId('setting');
  await expect(setting.getByLabel('مقدار')).toHaveValue('https://tapi.bale.ai');
  await expect(setting.getByRole('button', { name: 'آزمون' })).toBeVisible();
  await expect(setting.getByRole('button', { name: 'تأیید نسخهٔ ۴' })).toBeVisible();
  await expect(setting.getByRole('button', { name: 'بازگشت به نسخهٔ ۱' })).toBeVisible();
  await expect(setting.getByRole('button', { name: 'بازگشت به نسخهٔ ۲' })).toHaveCount(0);
  await expect(setting.getByRole('table')).toContainText('فروردین ۱۴۰۴');
  await setting.getByLabel('مقدار').fill('');
  await setting.getByRole('button', { name: 'ذخیره' }).click();
  await expect(setting.getByText('مقداری وارد کنید.')).toBeVisible();
});

test('axe: no serious or critical violations', async ({ page }) => {
  // The title is streamed with the page metadata; axe reports `document-title` until it arrives.
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  const blocking = results.violations
    .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
    .map(
      (violation) => `${violation.id}: ${violation.nodes.map((node) => node.target).join(', ')}`,
    );
  expect(blocking).toEqual([]);
});
