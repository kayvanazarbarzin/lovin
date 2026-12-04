// T-208 in a real browser: a shop page on an allowed origin embeds the widget from the Lavin host,
// the visitor accepts the consent text and sends; the message lands in the inbound pipeline; a reply
// sent the way the inbox does (`message.send.requested.v1` → webchat sender) shows up in the widget.
// A page on another origin gets no widget (the ingress answers 403).
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sendWebchat, webhookServer } from '@lavin/channel-gateway';
import { kekFromBytes, storeSecret } from '@lavin/settings';
import {
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { migrate } from '../../../tools/db-migrate/src/index.ts';

const tenant = randomUUID();
const account = randomUUID();
const alias = randomBytes(32).toString('base64url');
const kek = kekFromBytes(randomBytes(32));
let database: LavinDatabase;
let pool: pg.Pool;
let gateway: ReturnType<typeof webhookServer>;
let gatewayUrl: string;
let shop: Server;
let other: Server;
let otherUrl: string;

async function listen(server: Server) {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A plain host page embedding the widget from the Lavin host. */
function hostPage() {
  return createServer((_request, response) => {
    response
      .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      .end(
        `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><title>فروشگاه</title></head>` +
          `<body><h1>فروشگاه نمونه</h1>` +
          `<script src="${gatewayUrl}/public/webchat/widget.js" data-account="${alias}" defer></script>` +
          `</body></html>`,
      );
  });
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  database = await startLavinDatabase();
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool(database.app);
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'wc', 'وب‌چت')", [tenant]);
  await storeSecret(pool, kek, { tenantId: tenant, name: 'chnl.webchat' }, randomUUID());
  gateway = webhookServer({ pool, kek });
  gatewayUrl = await gateway.listen({ host: '127.0.0.1', port: 0 });
  shop = hostPage();
  other = hostPage();
  const shopUrl = await listen(shop);
  otherUrl = await listen(other);
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, webhook_secret_ref,
                               status, settings)
     SELECT $1, $2, 'webchat', $3, 'وب‌چت', id, 'active', $4 FROM conf.secret_ref
      WHERE tenant_id = $2 AND name = 'chnl.webchat'`,
    [account, tenant, alias, JSON.stringify({ allowed_origins: [shopUrl] })],
  );
});

test.afterAll(async () => {
  shop?.close();
  other?.close();
  await gateway?.close();
  await pool?.end();
  await database?.container.stop();
});

async function inboundTexts(visitor: string) {
  const { rows } = await pool.query<{ body: string }>(
    `SELECT m.body FROM chnl.message m JOIN chnl.conversation c ON c.id = m.conversation_id
      WHERE c.account_id = $1 AND c.external_chat_id = $2 AND m.direction = 'in'`,
    [account, visitor],
  );
  return rows.map((row) => row.body);
}

test('allowed origin: consent, send, and the inbox reply appears in the widget', async ({
  page,
}) => {
  const shopAddress = shop.address() as AddressInfo;
  await page.goto(`http://127.0.0.1:${shopAddress.port}/`);
  const widget = page.getByTestId('lavin-webchat');
  await widget.getByRole('button', { name: 'گفتگو' }).click();
  await expect(widget.getByText('با ارسال پیام، با ذخیرهٔ این گفتگو')).toBeVisible();
  await widget.getByRole('button', { name: 'موافقم' }).click();
  await widget.getByRole('textbox').fill('سلام، سفارش من کی می‌رسد؟');
  await widget.getByRole('button', { name: 'ارسال' }).click();
  await expect(widget.locator('[data-direction="in"]')).toHaveText(['سلام، سفارش من کی می‌رسد؟']);

  const { rows } = await pool.query<{ external_chat_id: string }>(
    'SELECT external_chat_id FROM chnl.conversation WHERE account_id = $1',
    [account],
  );
  const visitor = rows[0]?.external_chat_id ?? '';
  expect(await inboundTexts(visitor)).toEqual(['سلام، سفارش من کی می‌رسد؟']);

  await sendWebchat(pool, {
    channel: 'webchat',
    account_id: account,
    chat_id: visitor,
    text: 'فردا تحویل می‌شود.',
    client_msg_id: randomUUID(),
  });
  await expect(widget.locator('[data-direction="out"]')).toHaveText(['فردا تحویل می‌شود.'], {
    timeout: 15_000,
  });
});

test('another origin gets no widget', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/config')) asked.push(request.url());
  });
  await page.goto(`${otherUrl}/`);
  await expect.poll(() => asked.length).toBe(1);
  const answer = await fetch(asked[0] ?? '', { headers: { origin: otherUrl } });
  expect(answer.status).toBe(403);
  expect(answer.headers.get('access-control-allow-origin')).toBeNull();
  await page.waitForTimeout(500);
  await expect(page.getByTestId('lavin-webchat')).toHaveCount(0);
});
