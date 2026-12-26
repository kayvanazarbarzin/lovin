// Shared browser-test pieces around the `lavin` realm: a Valkey for BFF sessions, an own
// `next start` of the shared production build pointed at a test API, the break-glass user's
// Keycloak id and the login form.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, openSync, writeFileSync } from 'node:fs';
import { freePort, startOnFreePorts } from '@lavin/test-kit';
import { expect, type Locator, type Page } from '@playwright/test';
import { GenericContainer, Wait } from 'testcontainers';
import type { RealmStack } from '../../../../tools/keycloak-realm/src/stack.ts';
import { askAgainForLostFiles } from './lost-files.ts';

const VALKEY =
  'valkey/valkey:8.1.12-alpine@sha256:9971099af41c36e887aabdfe22b80c0fe45df949163dfc9cb434febc57cfc3fc';

export async function startValkey() {
  const password = randomBytes(24).toString('hex');
  const container = await startOnFreePorts(async () =>
    new GenericContainer(VALKEY)
      .withCommand(['valkey-server', '--requirepass', password])
      .withExposedPorts({ container: 6379, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
      .start(),
  );
  return {
    container,
    host: container.getHost(),
    port: container.getMappedPort(6379),
    password,
  };
}

export interface WebInput {
  port: number;
  base: string;
  realm: RealmStack;
  cache: Awaited<ReturnType<typeof startValkey>>;
  apiUrl: string;
  /** Test name: log `test-results/web-<name>.log` (audits: build dir `.next-e2e-<name>`). */
  name: string;
}

/** The build the Playwright web server makes once for every browser test file (T-575). */
export const E2E_DIST_DIR = '.next-e2e';

/** Outside Windows the server gets its own process group, so `stopWeb` can end all of it. */
export const OWN_GROUP = process.platform !== 'win32';

function webEnvironment(input: WebInput, distDir: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    NEXT_DIST_DIR: distDir,
    LAVIN_WEB_URL: input.base,
    OIDC_ISSUER: `${input.realm.keycloakUrl}/realms/lavin`,
    KEYCLOAK_WEB_CLIENT_SECRET: input.realm.secrets.webClientSecret,
    VALKEY_HOST: input.cache.host,
    VALKEY_PORT: String(input.cache.port),
    VALKEY_PASSWORD: input.cache.password,
    LAVIN_API_URL: input.apiUrl,
  };
}

const status = (url: string) =>
  fetch(url).then(
    (r) => r.status,
    () => 0,
  );

async function serve(input: WebInput, env: NodeJS.ProcessEnv): Promise<ChildProcess> {
  mkdirSync('test-results', { recursive: true });
  const log = openSync(`test-results/web-${input.name}.log`, 'w');
  const web = spawn(`pnpm exec next start -H 0.0.0.0 -p ${input.port}`, {
    shell: true,
    detached: OWN_GROUP,
    stdio: ['ignore', log, log],
    env,
  });
  await expect.poll(() => status(`${input.base}/styleguide`), { timeout: 180_000 }).toBe(200);
  return web;
}

/** `next start` on the shared build with this file's realm, Valkey and API. */
export function startWeb(input: WebInput): Promise<ChildProcess> {
  return serve(input, webEnvironment(input, E2E_DIST_DIR));
}

/** An own production build (`next build`, then `next start`) for the audit specs (T-416, T-417),
 * which run without the shared build's web server. Same environment as `startWeb`. */
export async function startWebProduction(input: WebInput): Promise<ChildProcess> {
  mkdirSync('test-results', { recursive: true });
  const env = webEnvironment(input, `.next-e2e-${input.name}`);
  const build = spawnSync('pnpm exec next build', { shell: true, env, encoding: 'utf8' });
  const buildLog = `test-results/web-${input.name}-build.log`;
  writeFileSync(
    buildLog,
    `${build.stdout}
${build.stderr}`,
  );
  if (build.status !== 0) throw new Error(`next build failed (${buildLog})`);
  return serve(input, env);
}

/** Stops the shell, pnpm and next together: killing only the shell left next running, and on a
 * CI runner a dozen leftover servers used up the memory. */
export function stopWeb(web: ChildProcess | undefined) {
  if (!web?.pid) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(web.pid), '/T', '/F']);
    return;
  }
  try {
    process.kill(-web.pid, 'SIGTERM');
  } catch {
    // The group has already exited.
  }
}

async function adminHeaders(realm: RealmStack) {
  const token = await fetch(`${realm.keycloakUrl}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({
      client_id: 'admin-cli',
      grant_type: 'password',
      username: 'admin',
      password: realm.secrets.adminPassword,
    }),
  }).then((r) => r.json() as Promise<{ access_token: string }>);
  return { authorization: 'Bearer ' + token.access_token };
}

async function userId(realm: RealmStack, username: string) {
  const users = await fetch(
    `${realm.keycloakUrl}/admin/realms/lavin/users?username=${username}&exact=true`,
    { headers: await adminHeaders(realm) },
  ).then((r) => r.json() as Promise<{ id: string }[]>);
  return users[0]?.id ?? '';
}

/** Keycloak id (= token `sub`) of the break-glass user. */
export function breakGlassSubject(realm: RealmStack) {
  return userId(realm, 'breakglass');
}

export interface RealmUser {
  username: string;
  password: string;
}

/** A realm user of the tenant with a password and a complete profile; returns its Keycloak id. */
export async function createRealmUser(realm: RealmStack, user: RealmUser) {
  const response = await fetch(`${realm.keycloakUrl}/admin/realms/lavin/users`, {
    method: 'POST',
    headers: { ...(await adminHeaders(realm)), 'content-type': 'application/json' },
    body: JSON.stringify({
      username: user.username,
      email: `${user.username}@e2e.test`,
      emailVerified: true,
      firstName: 'کاربر',
      lastName: 'دوم',
      enabled: true,
      // The token's tenant_id claim comes from this attribute (required for admins to set).
      attributes: { tenant_id: [realm.secrets.tenantId] },
      credentials: [{ type: 'password', value: user.password, temporary: false }],
    }),
  });
  expect(response.status).toBe(201);
  return userId(realm, user.username);
}

/** `page.goto`, tried again when Chromium drops the navigation because the host's addresses
 * changed: on a CI runner the other worker's containers add and remove Docker networks (T-586).
 * The pause lets Chromium's own error page open first; it would interrupt the next try. From here on
 * the pages of this context also ask again for lost script and style files (T-618). */
export async function goto(page: Page, url: string, options?: Parameters<Page['goto']>[1]) {
  await askAgainForLostFiles(page.context());
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await page.goto(url, options);
    } catch (error) {
      if (attempt >= 3 || !String(error).includes('net::ERR_NETWORK_CHANGED')) throw error;
      await page.waitForTimeout(500);
    }
  }
}

/** Opens `url`, signs in at Keycloak (break-glass unless `user`) and waits to be back on `url`. */
export async function signIn(page: Page, url: string, realm: RealmStack, user?: RealmUser) {
  await goto(page, url);
  await expect(page).toHaveURL(/\/realms\/lavin\/protocol\/openid-connect\/auth/u, {
    timeout: 90_000,
  });
  await page.locator('#username').fill(user?.username ?? 'breakglass');
  await page.locator('#password').fill(user?.password ?? realm.secrets.breakGlassPassword);
  await page.locator('#kc-login').click();
  await expect(page).toHaveURL(url, { timeout: 90_000 });
}

/** Waits until React has hydrated `locator`'s element (its props are attached to the DOM node), so
 * a click reaches its handler. On a slow CI runner `networkidle` can come before hydration, and a
 * click before it is lost or submits the form natively (the page reloads). */
export async function untilHydrated(locator: Locator) {
  const hydratedElement = () =>
    locator.evaluate((element) =>
      Object.keys(element).some((key) => key.startsWith('__reactProps$')),
    );
  await expect.poll(hydratedElement, { timeout: 60_000 }).toBe(true);
}

/** Holds back the page's JavaScript files until the returned function is called: the page is visible
 * but React has not hydrated it, as on a slow line (T-615). Inline scripts still run. Open the page
 * with `waitUntil: 'domcontentloaded'`; `load` waits for the held files. */
export async function holdScripts(page: Page) {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/_next\/static\/.+\.js/u, async (route) => {
    await released;
    await route.continue();
  });
  return release;
}

/** Answers the question a destructive button asks first (T-607): `action` names the button in it. */
export async function confirmAction(page: Page, action: string) {
  await page.getByRole('dialog').getByRole('button', { name: action, exact: true }).click();
}

/** Opens a closed group of the side navigation (T-607). */
export async function openNavGroup(page: Page, name: string) {
  const title = page.getByRole('navigation').locator('summary', { hasText: name });
  if (!(await title.evaluate((node) => (node.parentElement as HTMLDetailsElement).open)))
    await title.click();
}
