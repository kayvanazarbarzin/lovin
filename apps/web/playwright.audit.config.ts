// Audit runs on a production build (`next build` + `next start`, started by each spec, so no
// `next dev` here): `pnpm --filter @lavin/web test:vitals` (T-416, NFR-005 Core Web Vitals) and
// `pnpm --filter @lavin/web test:zap` (T-417, OWASP ZAP baseline; T-549, active scans of the plugin
// endpoints in plugin-zap.e2e.ts).
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  testMatch: ['web-vitals.e2e.ts', 'zap.e2e.ts', 'plugin-zap.e2e.ts'],
  timeout: 1_200_000,
  fullyParallel: false,
  reporter: [['list']],
  use: {
    locale: 'fa-IR',
    timezoneId: 'Asia/Tehran',
    actionTimeout: 60_000,
    navigationTimeout: 60_000,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
