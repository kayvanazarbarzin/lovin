// T-620: the connection breaks while a page sends something. The page must say so, keep what was
// typed and let the user try again; before, it stayed busy or gave way to the error page.
import type { Page } from '@playwright/test';

/** What the page says when no answer came: the work may have been done all the same. */
export const LOST =
  'ارتباط قطع شد و شاید این کار انجام شده باشد. نتیجه را ببینید و اگر لازم بود دوباره تلاش کنید.';

/** Drops the next server action `page` sends; the ones after it go through. */
export async function loseNextAction(page: Page) {
  let lost = false;
  await page.route('**/*', async (route) => {
    if (lost || !route.request().headers()['next-action']) return route.fallback();
    lost = true;
    return route.abort('connectionreset');
  });
}
