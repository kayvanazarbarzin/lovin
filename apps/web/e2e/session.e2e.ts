// T-009 in a real browser: login → protected page → logout against the production realm (Keycloak +
// Samba AD in Testcontainers) and a real Valkey; tokens never reach browser JS; a Keycloak
// back-channel logout ends the web session within 60 s.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, openSync } from 'node:fs';
import { disableRyukOnWindows, freePort, startOnFreePorts } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { E2E_DIST_DIR, goto, OWN_GROUP, stopWeb } from './support/web-stack.ts';

disableRyukOnWindows();
const VALKEY =
  'valkey/valkey:8.1.12-alpine@sha256:9971099af41c36e887aabdfe22b80c0fe45df949163dfc9cb434febc57cfc3fc';
let stack: RealmStack;
let valkey: StartedTestContainer;
let web: ChildProcess;
let base: string;

test.describe.configure({ mode: 'serial' });

async function startValkey() {
  const password = randomBytes(24).toString('hex');
  valkey = await startOnFreePorts(async () =>
    new GenericContainer(VALKEY)
      .withCommand(['valkey-server', '--requirepass', password])
      .withExposedPorts({ container: 6379, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
      .start(),
  );
  return { host: valkey.getHost(), port: valkey.getMappedPort(6379), password };
}

async function startWeb(port: number, valkeyAddress: Awaited<ReturnType<typeof startValkey>>) {
  mkdirSync('test-results', { recursive: true });
  const log = openSync('test-results/web-session.log', 'w');
  // One command string (port is a number): pnpm is a .cmd shim on Windows, so a shell is needed.
  web = spawn(`pnpm exec next start -H 0.0.0.0 -p ${port}`, {
    shell: true,
    detached: OWN_GROUP,
    // Server output for failure analysis (gitignored).
    stdio: ['ignore', log, log],
    env: {
      ...process.env,
      NEXT_DIST_DIR: E2E_DIST_DIR,
      LAVIN_WEB_URL: base,
      OIDC_ISSUER: `${stack.keycloakUrl}/realms/lavin`,
      KEYCLOAK_WEB_CLIENT_SECRET: stack.secrets.webClientSecret,
      VALKEY_HOST: valkeyAddress.host,
      VALKEY_PORT: String(valkeyAddress.port),
      VALKEY_PASSWORD: valkeyAddress.password,
      // No API in this test: the home page shows its error line, the session is what matters.
      LAVIN_API_URL: 'http://127.0.0.1:9',
    },
  });
  await expect
    .poll(
      () =>
        fetch(`${base}/styleguide`).then(
          (r) => r.status,
          () => 0,
        ),
      { timeout: 180_000 },
    )
    .toBe(200);
}

test.beforeAll(async () => {
  test.setTimeout(900_000);
  const port = await freePort();
  base = `http://localhost:${port}`;
  const backchannel = `http://host.docker.internal:${port}/auth/backchannel-logout`;
  const [, valkeyAddress] = await Promise.all([
    startRealmStack({ LAVIN_WEB_URL: base, KEYCLOAK_WEB_BACKCHANNEL_URL: backchannel }).then(
      (value) => {
        stack = value;
      },
    ),
    startValkey(),
  ]);
  await startWeb(port, valkeyAddress);
});

test.afterAll(async () => {
  stopWeb(web);
  await Promise.all([stack?.stop(), valkey?.stop()]);
});

async function signIn(page: Page) {
  await goto(page, `${base}/`);
  // The first request compiles the auth routes in the dev server.
  await expect(page).toHaveURL(/\/realms\/lavin\/protocol\/openid-connect\/auth/u, {
    timeout: 90_000,
  });
  await page.locator('#username').fill('breakglass');
  await page.locator('#password').fill(stack.secrets.breakGlassPassword);
  await page.locator('#kc-login').click();
  await expect(page).toHaveURL(`${base}/`);
  await expect(page.getByRole('button', { name: 'خروج' })).toBeVisible();
}

/** Every value script can read: cookies, local and session storage. */
const scriptVisible = (page: Page) =>
  page.evaluate(() =>
    [document.cookie, ...Object.values(localStorage), ...Object.values(sessionStorage)].join('\n'),
  );

async function adminLogoutAll() {
  const tokenResponse = await fetch(
    `${stack.keycloakUrl}/realms/master/protocol/openid-connect/token`,
    {
      method: 'POST',
      body: new URLSearchParams({
        client_id: 'admin-cli',
        grant_type: 'password',
        username: 'admin',
        password: stack.secrets.adminPassword,
      }),
    },
  );
  const { access_token } = (await tokenResponse.json()) as { access_token: string };
  const headers = { authorization: 'Bearer ' + access_token };
  const users = await fetch(
    `${stack.keycloakUrl}/admin/realms/lavin/users?username=breakglass&exact=true`,
    {
      headers,
    },
  ).then((r) => r.json() as Promise<{ id: string }[]>);
  const response = await fetch(
    `${stack.keycloakUrl}/admin/realms/lavin/users/${users[0]?.id}/logout`,
    {
      method: 'POST',
      headers,
    },
  );
  expect(response.status).toBe(204);
}

test('login → protected page → logout; tokens never reach browser JS', async ({
  page,
  context,
}) => {
  await signIn(page);
  const cookies = await context.cookies(base);
  const session = cookies.find((cookie) => cookie.name.startsWith('__Host-'));
  expect(session).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax', path: '/' });
  const visible = await scriptVisible(page);
  expect(visible).not.toContain('eyJ'); // no JWT (access, refresh or id token) readable by script
  expect(visible).not.toContain(session?.value ?? 'session-cookie');
  await page.getByRole('button', { name: 'خروج' }).click();
  await page.waitForLoadState('networkidle');
  await goto(page, `${base}/`);
  await expect(page).toHaveURL(/\/realms\/lavin\/protocol\/openid-connect\/auth/u);
});

test('Keycloak back-channel logout ends the web session within 60 s', async ({ page }) => {
  await signIn(page);
  const started = Date.now();
  await adminLogoutAll();
  await expect
    .poll(
      async () => {
        await goto(page, `${base}/`);
        return /openid-connect\/auth/u.test(page.url());
      },
      { timeout: 58_000, intervals: [500] },
    )
    .toBe(true);
  expect(Date.now() - started).toBeLessThan(60_000);
});
