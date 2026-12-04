// Real Rubika capability check (T-205; ADR-005 §Channel 6). Run only with the owner's test bot.
// Usage from services/channel-gateway:   pnpm rubika:check
// Reads ../../.env: RUBIKA_TEST_BOT_TOKEN (required), RUBIKA_TEST_CHAT_ID (one text message),
// RUBIKA_TEST_WEBHOOK_URL (updateBotEndpoints with a public HTTPS URL), RUBIKA_TEST_PROXY_URL.
// Prints one line per capability — never the token.
import { ProxyAgent } from 'undici';
import { rubikaApi, RubikaApiError } from './api.ts';

const env = (name: string) => process.env[`RUBIKA_TEST_${name}`];
const token = env('BOT_TOKEN');
if (!token) {
  console.error('RUBIKA_TEST_BOT_TOKEN is not set (token of a Rubika test bot).');
  process.exit(2);
}
const proxyUrl = env('PROXY_URL');
const api = rubikaApi({ token, ...(proxyUrl ? { dispatcher: new ProxyAgent(proxyUrl) } : {}) });
const results: [string, string][] = [];

async function check(name: string, run: () => Promise<string>) {
  try {
    results.push([name, 'verified: ' + (await run())]);
  } catch (error) {
    results.push([name, 'failed: ' + (error instanceof RubikaApiError ? error.message : 'error')]);
  }
}

await check('connect (getMe)', async () => `bot ${(await api.getMe()).bot?.bot_id ?? '?'}`);
await check(
  'polling (getUpdates)',
  async () => `${(await api.getUpdates(null, 1)).updates.length}`,
);
const chatId = env('CHAT_ID');
if (chatId)
  await check('text (sendMessage)', async () => {
    const sent = await api.sendMessage(chatId, 'آزمون اتصال لاوین — Lavin capability test');
    return `message_id ${sent.message_id}`;
  });
const webhookUrl = env('WEBHOOK_URL');
if (webhookUrl)
  await check('webhook (updateBotEndpoints)', async () => {
    await api.updateBotEndpoints(webhookUrl);
    return 'accepted';
  });
console.log(`rubika${proxyUrl ? ' (via proxy)' : ''}`);
for (const [name, result] of results) console.log(`${name.padEnd(32)} ${result}`);
