// Browser tests (AT-11, axe, BFF session). `pnpm --filter @lavin/web test:e2e`; Chromium only
// (owner decision 2026-11-28). The style guide needs no backend; session tests start their own.
import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env['E2E_WEB_PORT'] ?? 3100);

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.e2e.ts',
  // Production-build audits (web vitals, ZAP) have their own config: playwright.audit.config.ts.
  testIgnore: ['**/web-vitals.e2e.ts', '**/zap.e2e.ts', '**/plugin-zap.e2e.ts'],
  timeout: 60_000,
  // A shared CI runner can still be slow for a moment (two workers, containers starting, Ollama);
  // one retry there, reported as flaky.
  retries: process.env['CI'] ? 1 : 0,
  fullyParallel: false,
  reporter: [['list']],
  use: { baseURL: `http://localhost:${PORT}`, locale: 'fa-IR', timezoneId: 'Asia/Tehran' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  // One production build for every test file (T-575): built here once into `.next-e2e`, without
  // any test environment (the server reads its configuration per request), then served for the
  // style guide; each file's own `next start` (e2e/support/web-stack.ts) reuses it. Nothing is
  // compiled on a first request, so a run of one file pays for one whole build.
  webServer: {
    command: `pnpm exec next build --webpack && pnpm exec next start -p ${PORT}`,
    env: { NEXT_DIST_DIR: '.next-e2e' },
    // The build's output goes to the run log (its time and route list).
    stdout: 'pipe',
    url: `http://localhost:${PORT}/styleguide`,
    reuseExistingServer: false,
    timeout: 900_000,
  },
});
