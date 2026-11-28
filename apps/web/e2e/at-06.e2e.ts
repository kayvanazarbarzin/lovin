// AT-06 in a real browser (T-116): signed in through the `lavin` realm, the user drags a BPM card
// on the kanban board. Flowable refuses the illegal move → the card goes back and the reason is
// shown; the legal move is kept and the next user task arrives over SSE. axe on the board page.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, openSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startBoardStack, type BoardStack } from './support/board-stack.ts';

disableRyukOnWindows();
const VALKEY =
  'valkey/valkey:8.1.12-alpine@sha256:9971099af41c36e887aabdfe22b80c0fe45df949163dfc9cb434febc57cfc3fc';
let realm: RealmStack;
let backend: BoardStack;
let valkey: StartedTestContainer;
let web: ChildProcess;
let base: string;
const board = { id: randomUUID(), team: randomUUID(), columns: {} as Record<string, string> };

test.describe.configure({ mode: 'serial' });

async function startValkey() {
  const password = randomBytes(24).toString('hex');
  valkey = await new GenericContainer(VALKEY)
    .withCommand(['valkey-server', '--requirepass', password])
    .withExposedPorts({ container: 6379, host: await freePort() })
    .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
    .start();
  return { host: valkey.getHost(), port: valkey.getMappedPort(6379), password };
}

async function startWeb(port: number, cache: Awaited<ReturnType<typeof startValkey>>) {
  mkdirSync('test-results', { recursive: true });
  const log = openSync('test-results/web-board.log', 'w');
  web = spawn(`pnpm exec next dev -H 0.0.0.0 -p ${port}`, {
    shell: true,
    stdio: ['ignore', log, log],
    env: {
      ...process.env,
      NEXT_DIST_DIR: '.next-e2e-board',
      LAVIN_WEB_URL: base,
      OIDC_ISSUER: `${realm.keycloakUrl}/realms/lavin`,
      KEYCLOAK_WEB_CLIENT_SECRET: realm.secrets.webClientSecret,
      VALKEY_HOST: cache.host,
      VALKEY_PORT: String(cache.port),
      VALKEY_PASSWORD: cache.password,
      LAVIN_API_URL: backend.apiUrl,
    },
  });
  const ready = () =>
    fetch(`${base}/styleguide`).then(
      (r) => r.status,
      () => 0,
    );
  await expect.poll(ready, { timeout: 180_000 }).toBe(200);
}

/** Keycloak id (= token `sub`) of the break-glass user. */
async function breakGlassSubject() {
  const token = await fetch(`${realm.keycloakUrl}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({
      client_id: 'admin-cli',
      grant_type: 'password',
      username: 'admin',
      password: realm.secrets.adminPassword,
    }),
  }).then((r) => r.json() as Promise<{ access_token: string }>);
  const users = await fetch(
    `${realm.keycloakUrl}/admin/realms/lavin/users?username=breakglass&exact=true`,
    { headers: { authorization: 'Bearer ' + token.access_token } },
  ).then((r) => r.json() as Promise<{ id: string }[]>);
  return users[0]?.id ?? '';
}

/** Tenant of the realm, the content team (support_supervisor = team scope) and its board. */
async function seedTenant(tenant: string) {
  const { pool } = backend;
  const unit = randomUUID();
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query(
    "INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'محتوا')",
    [tenant, unit],
  );
  await pool.query(
    "INSERT INTO orgs.team (tenant_id, id, business_unit_id, name) VALUES ($1, $2, $3, 'تیم محتوا')",
    [tenant, board.team, unit],
  );
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, 'breakglass', 'breakglass', 'local') RETURNING id`,
    [tenant, await breakGlassSubject()],
  );
  await pool.query('INSERT INTO orgs.team_member (team_id, user_id) VALUES ($1, $2)', [
    board.team,
    rows[0]?.id,
  ]);
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = 'support_supervisor'`,
    [tenant, rows[0]?.id],
  );
  await seedBoard(tenant);
}

async function seedBoard(tenant: string) {
  await backend.pool.query(
    `INSERT INTO task.board (id, tenant_id, key, name, owner_team, swimlane_by)
     VALUES ($1, $2, 'content', 'برد محتوا', $3, 'team')`,
    [board.id, tenant, board.team],
  );
  const columns = [
    ['awaiting', 'در انتظار تأیید', null],
    ['approved', 'تأیید شد', 'approved'],
    ['published', 'منتشر شد', 'published'],
  ] as const;
  for (const [position, [key, name, outcome]] of columns.entries()) {
    const { rows } = await backend.pool.query<{ id: string }>(
      `INSERT INTO task.board_column (board_id, key, name, position, bpm_outcome, wip_limit)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [board.id, key, name, position, outcome, key === 'awaiting' ? null : 5],
    );
    board.columns[key] = rows[0]?.id ?? '';
  }
}

test.beforeAll(async () => {
  test.setTimeout(1_200_000);
  const port = await freePort();
  base = `http://localhost:${port}`;
  const [stack, cache] = await Promise.all([
    startRealmStack({ LAVIN_WEB_URL: base }),
    startValkey(),
  ]);
  realm = stack;
  backend = await startBoardStack(realm.keycloakUrl);
  await seedTenant(realm.secrets.tenantId);
  await startWeb(port, cache);
});

test.afterAll(async () => {
  if (web?.pid) {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(web.pid), '/T', '/F']);
    else web.kill('SIGTERM');
  }
  await Promise.all([backend?.stop(), realm?.stop(), valkey?.stop()]);
});

async function openBoard(page: Page) {
  await page.goto(`${base}/tasks/boards/${board.id}`);
  await expect(page).toHaveURL(/\/realms\/lavin\/protocol\/openid-connect\/auth/u, {
    timeout: 90_000,
  });
  await page.locator('#username').fill('breakglass');
  await page.locator('#password').fill(realm.secrets.breakGlassPassword);
  await page.locator('#kc-login').click();
  await expect(page).toHaveURL(`${base}/tasks/boards/${board.id}`, { timeout: 90_000 });
  await expect(page.getByRole('heading', { name: 'برد محتوا' })).toBeVisible();
  // dnd-kit adds its screen-reader instructions only once the board is hydrated.
  await expect(page.locator('[id^="DndDescribedBy"]')).toBeAttached({ timeout: 60_000 });
  await page.waitForLoadState('networkidle');
}

const cell = (page: Page, column: string) =>
  page.locator(`[data-testid="board-cell"][data-column-id="${board.columns[column]}"]`);

/** A pointer drag with intermediate moves, as dnd-kit's PointerSensor needs. */
async function drag(page: Page, card: Locator, target: Locator) {
  const from = await card.boundingBox();
  const to = await target.boundingBox();
  if (!from || !to) throw new Error('card or column not visible');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2, { steps: 5 });
  await page.mouse.move(to.x + to.width / 2, to.y + 20, { steps: 15 });
  await page.mouse.up();
}

test('AT-06: illegal drag rolls back with the reason; legal drag stays; SSE adds the next task', async ({
  page,
}) => {
  const tenant = realm.secrets.tenantId;
  await backend.flowable.start('BPM-CONTENT-01', { lavinTeamId: board.team }, 'post-e2e');
  await backend.pump(tenant);
  await openBoard(page);
  const card = cell(page, 'awaiting').getByTestId('task-card').filter({ hasText: 'تأیید محتوا' });
  await expect(card).toBeVisible();

  await drag(page, card.locator('[role="button"]'), cell(page, 'published'));
  await expect(page.getByTestId('board-message')).toHaveText(
    'فرایند این انتقال را مجاز نمی‌داند؛ کارت به جای قبلی برگشت.',
  );
  await expect(card).toBeVisible();
  await expect(cell(page, 'published').getByTestId('task-card')).toHaveCount(0);

  await drag(page, card.locator('[role="button"]'), cell(page, 'approved'));
  await expect(page.getByTestId('board-message')).toContainText('منتقل شد');
  await expect(cell(page, 'approved').getByTestId('task-card')).toHaveCount(1);
  await backend.pump(tenant);
  await expect(cell(page, 'awaiting').getByText('انتشار')).toBeVisible({ timeout: 20_000 });

  const results = await new AxeBuilder({ page }).analyze();
  const serious = results.violations.filter((item) =>
    ['serious', 'critical'].includes(item.impact ?? ''),
  );
  expect(serious.map((item) => item.id)).toEqual([]);
});
