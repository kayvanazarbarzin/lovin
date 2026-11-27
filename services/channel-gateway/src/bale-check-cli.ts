// Real Bale capability check (T-022, ADR-005 §Channel 6). Usage from services/channel-gateway:
//   pnpm bale:check            (reads ../../.env)
// Needs BALE_TEST_BOT_TOKEN; optional BALE_TEST_CHAT_ID (send test) and BALE_TEST_WEBHOOK_URL
// (public HTTPS URL for setWebhook with a secret token). Prints results only — never the token.
import { randomBytes } from 'node:crypto';
import { baleApi, BaleError } from './bale.ts';

const token = process.env['BALE_TEST_BOT_TOKEN'];
if (!token) {
  console.error('BALE_TEST_BOT_TOKEN is not set (bot token from @BotFather in Bale).');
  process.exit(2);
}
const api = baleApi({ token });
const results: [string, string][] = [];

async function check(name: string, run: () => Promise<string>) {
  try {
    results.push([name, 'verified: ' + (await run())]);
  } catch (error) {
    results.push([name, 'failed: ' + (error instanceof BaleError ? error.message : 'error')]);
  }
}

await check('getMe', async () => `bot id ${(await api.getMe()).id}`);
await check('getWebhookInfo', async () => `url set: ${Boolean((await api.getWebhookInfo()).url)}`);
const webhookUrl = process.env['BALE_TEST_WEBHOOK_URL'];
if (webhookUrl) {
  await check('setWebhook + secret_token', async () => {
    await api.setWebhook(webhookUrl, randomBytes(32).toString('base64url'));
    return 'accepted';
  });
  await check('deleteWebhook', async () => String(await api.deleteWebhook()));
}
const chatId = process.env['BALE_TEST_CHAT_ID'];
if (chatId) {
  await check('sendMessage (text)', async () => {
    const sent = await api.sendMessage(chatId, 'آزمون اتصال لاوین — Lavin capability test');
    return `message_id ${sent.message_id}`;
  });
}
for (const [name, result] of results) console.log(`${name.padEnd(28)} ${result}`);
