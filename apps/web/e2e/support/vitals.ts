// Core Web Vitals in the browser tests (T-416, PRD NFR-005): the web-vitals library (Apache-2.0)
// runs in the page and keeps the newest LCP, CLS and INP values; a run applies a fixed test network
// and CPU slowdown through the Chrome DevTools Protocol; the budget is judged on the 75th
// percentile of several loads per page.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';

// The package exports only its module builds; the script build sits next to them in dist/.
const require = createRequire(import.meta.url);
const LIBRARY = join(dirname(require.resolve('web-vitals')), 'web-vitals.iife.js');

/** The test network of NFR-005 («شبکه آزمایشی مشخص»): office broadband and a mid-range laptop. */
export const TEST_NETWORK = {
  name: '10 Mbps down / 5 Mbps up, 40 ms RTT, CPU 4× slower',
  latency: 40,
  downloadThroughput: (10 * 1024 * 1024) / 8,
  uploadThroughput: (5 * 1024 * 1024) / 8,
  cpuRate: 4,
};

export const BUDGET = { lcp: 2500, inp: 200, cls: 0.1 };
export type Metric = keyof typeof BUDGET;
export type Vitals = Record<Metric, number | null>;

// Runs right after the library in the same init script: the library's top-level `var webVitals`
// is not a window global when Playwright evaluates a separate init script.
const LISTENERS = `
window.__vitals = {};
for (const name of ['onLCP', 'onCLS', 'onINP']) {
  webVitals[name]((metric) => { window.__vitals[metric.name.toLowerCase()] = metric.value; },
    { reportAllChanges: true });
}`;

/** Loads the library and its listeners into every document the page opens. */
export async function collectVitals(page: Page) {
  const library = await readFile(LIBRARY, 'utf8');
  await page.addInitScript({ content: `${library}\n;${LISTENERS}` });
}

export async function throttle(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: TEST_NETWORK.latency,
    downloadThroughput: TEST_NETWORK.downloadThroughput,
    uploadThroughput: TEST_NETWORK.uploadThroughput,
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: TEST_NETWORK.cpuRate });
}

export async function readVitals(page: Page): Promise<Vitals> {
  const store = await page.evaluate(
    () => (window as unknown as { __vitals: Record<string, number> }).__vitals,
  );
  return { lcp: store['lcp'] ?? null, inp: store['inp'] ?? null, cls: store['cls'] ?? null };
}

/** Nearest-rank 75th percentile; null when no load reported the metric. */
export function p75(values: (number | null)[]) {
  const sorted = values.filter((value): value is number => value !== null).sort((a, b) => a - b);
  return sorted.length ? (sorted[Math.ceil(0.75 * sorted.length) - 1] ?? null) : null;
}
