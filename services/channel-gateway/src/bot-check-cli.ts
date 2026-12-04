// Real Bot API capability check (T-022 Bale, T-203 Telegram; ADR-005 §Channel 6).
// Usage from services/channel-gateway:   pnpm bot:check bale | pnpm bot:check telegram
// Reads ../../.env. Needs <P>_TEST_BOT_TOKEN (P = BALE or TELEGRAM); optional <P>_TEST_CHAT_ID (text
// and media sends), <P>_TEST_WEBHOOK_URL (public HTTPS URL for setWebhook with a secret token) and
// <P>_TEST_PROXY_URL (HTTP/HTTPS proxy, as the admin setting `channels.proxy` would apply).
// Prints one line per capability — never the token.
import { randomBytes } from 'node:crypto';
import { ProxyAgent } from 'undici';
import { botApi, BotApiError, type BotProvider } from './bot-api.ts';

const provider = process.argv[2];
if (provider !== 'bale' && provider !== 'telegram') {
  console.error('usage: pnpm bot:check <bale|telegram>');
  process.exit(2);
}
const prefix = provider.toUpperCase();
const env = (name: string) => process.env[`${prefix}_TEST_${name}`];
const token = env('BOT_TOKEN');
if (!token) {
  console.error(`${prefix}_TEST_BOT_TOKEN is not set (bot token from the provider's BotFather).`);
  process.exit(2);
}
const proxyUrl = env('PROXY_URL');
const api = botApi({
  provider: provider satisfies BotProvider,
  token,
  ...(proxyUrl ? { dispatcher: new ProxyAgent(proxyUrl) } : {}),
});
const results: [string, string][] = [];

async function check(name: string, run: () => Promise<string>) {
  try {
    results.push([name, 'verified: ' + (await run())]);
  } catch (error) {
    results.push([name, 'failed: ' + (error instanceof BotApiError ? error.message : 'error')]);
  }
}

await check('connect (getMe)', async () => `bot id ${(await api.getMe()).id}`);
await check('webhook (getWebhookInfo)', async () => {
  return `url set: ${Boolean((await api.getWebhookInfo()).url)}`;
});
const webhookUrl = env('WEBHOOK_URL');
if (webhookUrl) {
  await check('webhook (setWebhook + secret_token)', async () => {
    await api.setWebhook(webhookUrl, randomBytes(32).toString('base64url'));
    return 'accepted';
  });
  await check('webhook (deleteWebhook)', async () => String(await api.deleteWebhook()));
}
const chatId = env('CHAT_ID');
if (chatId) {
  await check('text (sendMessage)', async () => {
    const sent = await api.sendMessage(chatId, 'آزمون اتصال لاوین — Lavin capability test');
    return `message_id ${sent.message_id}`;
  });
  await check('media (sendDocument)', async () => {
    const file = {
      name: 'lavin-test.txt',
      contentType: 'text/plain',
      content: Buffer.from('Lavin'),
    };
    return `message_id ${(await api.sendFile(chatId, file, 'Lavin media test')).message_id}`;
  });
}
console.log(`${provider}${proxyUrl ? ' (via proxy)' : ''}`);
for (const [name, result] of results) console.log(`${name.padEnd(36)} ${result}`);
