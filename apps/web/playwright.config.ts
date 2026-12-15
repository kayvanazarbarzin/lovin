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
  // On a shared CI runner `next dev` compiles each page on its first request, which can take over
  // two minutes when the other worker is compiling too; one retry there, reported as flaky.
  retries: process.env['CI'] ? 1 : 0,
  fullyParallel: false,
  reporter: [['list']],
  use: { baseURL: `http://localhost:${PORT}`, locale: 'fa-IR', timezoneId: 'Asia/Tehran' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `pnpm exec next dev -p ${PORT}`,
    url: `http://localhost:${PORT}/styleguide`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
