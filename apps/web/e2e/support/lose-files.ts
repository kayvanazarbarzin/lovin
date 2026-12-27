// T-621: script and style files of a page get lost on the way, as when the connection breaks.
import type { Page } from '@playwright/test';

/** Drops the first `times` requests for each file `files` names; returns the requests per file. */
export async function loseFiles(page: Page, files: RegExp, times: number) {
  const requests = new Map<string, number>();
  await page.route(files, async (route) => {
    const url = route.request().url();
    const count = (requests.get(url) ?? 0) + 1;
    requests.set(url, count);
    await (count > times ? route.continue() : route.abort('failed'));
  });
  return requests;
}
