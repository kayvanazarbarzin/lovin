// @integration — T-212 on a migrated database, Valkey and a Bot API stand-in: the per-account rate
// limit holds across two worker processes; the channel circuit breaker opens after consecutive
// failures (sends are deferred without reaching the provider), lets exactly one probe through
// when the open period ends, and closes on its success so every message is sent once.
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { DeferredError } from '@lavin/events';
import {
  CATALOG,
  CHANNEL_RATE_LIMITS_KEY,
  kekFromBytes,
  storeSecret,
  syncDefinitions,
} from '@lavin/settings';
import {
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  startValkey,
  withClient,
  type LavinDatabase,
  type StartedValkey,
} from '@lavin/test-kit';
import { Redis } from 'ioredis';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { channelThrottle, sendBot, type BotSend } from './index.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const limited = randomUUID();
const breakerAccount = randomUUID();
const token = randomBytes(24).toString('hex');
const kekBytes = randomBytes(32);
const kek = kekFromBytes(kekBytes);
const LIMIT = { per_second: 5, burst: 2 };
const verified = { text: { supported: true, verified_at: '2026-12-01T00:00:00Z' } };
/** Successful sends at the stand-in: chat id, text, arrival time. */
const sent: { chatId: string; text: string; at: number }[] = [];
let failedCalls = 0;
let down = false;
let database: LavinDatabase;
let valkeyServer: StartedValkey;
let valkey: Redis;
let pool: pg.Pool;
let bale: Server;
let baleUrl: string;

async function startBale() {
  bale = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      const params = JSON.parse(body || '{}') as { chat_id?: string; text?: string };
      const ok = request.url === `/bot${token}/sendMessage` && !down;
      if (ok)
        sent.push({ chatId: String(params.chat_id), text: String(params.text), at: Date.now() });
      else failedCalls += 1;
      response
        .writeHead(ok ? 200 : 502, { 'content-type': 'application/json' })
        .end(
          JSON.stringify(ok ? { ok: true, result: { message_id: sent.length } } : { ok: false }),
        );
    });
  });
  await new Promise<void>((done) => bale.listen(0, '127.0.0.1', done));
  baleUrl = `http://127.0.0.1:${(bale.address() as AddressInfo).port}`;
}

async function addAccount(id: string) {
  const name = `chnl.bale.${id}`;
  await storeSecret(pool, kek, { tenantId: tenant, name }, token);
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, credential_ref,
                               capabilities, status)
     SELECT $1, $2, 'bale', $3, 'بله', id, $5, 'active' FROM conf.secret_ref
      WHERE tenant_id = $2 AND name = $4`,
    [id, tenant, `bale-${id}`, name, JSON.stringify(verified)],
  );
}

beforeAll(async () => {
  [database, valkeyServer] = await Promise.all([startLavinDatabase(), startValkey()]);
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool({ ...database.app, max: 6 });
  valkey = new Redis(valkeyServer);
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'th', 'Throttle')", [
    tenant,
  ]);
  await pool.query(
    `INSERT INTO auth.permission (key, module, description)
     VALUES ('admin.settings.change', 'admin', 'settings') ON CONFLICT DO NOTHING`,
  );
  await syncDefinitions(
    pool,
    CATALOG.filter((definition) => definition.key === CHANNEL_RATE_LIMITS_KEY),
  );
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ($1, $2, 'prod', $3, 1, 'active', $4)`,
    [CHANNEL_RATE_LIMITS_KEY, tenant, JSON.stringify({ bale: LIMIT }), randomUUID()],
  );
  await addAccount(limited);
  await addAccount(breakerAccount);
  await startBale();
});

afterAll(async () => {
  bale?.close();
  valkey?.disconnect();
  await pool?.end();
  await Promise.all([database?.container.stop(), valkeyServer?.stop()]);
});

const request = (accountId: string, chatId: string, text: string): BotSend => ({
  channel: 'bale',
  account_id: accountId,
  chat_id: chatId,
  text,
  client_msg_id: randomUUID(),
});

function runChild(requests: BotSend[], startAt: number) {
  const script = fileURLToPath(new URL('./test-support/throttle-child.ts', import.meta.url));
  const input = {
    database: database.app,
    valkey: { host: valkeyServer.host, port: valkeyServer.port, password: valkeyServer.password },
    kek: kekBytes.toString('base64'),
    baseUrl: baleUrl,
    startAt,
    requests,
  };
  const child = spawn(process.execPath, [script], {
    env: { ...process.env, THROTTLE_CHILD: JSON.stringify(input) },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  return new Promise<number | null>((done) => child.once('exit', done));
}

/** Most sends seen in any window of `ms`. */
function busiest(times: number[], ms: number) {
  const sorted = [...times].sort((a, b) => a - b);
  let most = 0;
  for (let start = 0, end = 0; end < sorted.length; end += 1) {
    while ((sorted[end] ?? 0) - (sorted[start] ?? 0) >= ms) start += 1;
    most = Math.max(most, end - start + 1);
  }
  return most;
}

describe('per-account rate limit (T-212)', () => {
  it('holds across two worker processes sending on the same account', async () => {
    const perChild = 8;
    const batch = (chat: string) =>
      Array.from({ length: perChild }, (_, n) => request(limited, chat, `rate ${chat} ${n}`));
    const startAt = Date.now() + 3_000;
    const codes = await Promise.all([
      runChild(batch('1001'), startAt),
      runChild(batch('1002'), startAt),
    ]);
    expect(codes).toEqual([0, 0]);

    const times = sent.filter((row) => row.text.startsWith('rate ')).map((row) => row.at);
    expect(times).toHaveLength(2 * perChild);
    // Token bucket: at most burst + rate sends in any second, and the whole batch takes at least
    // (count − burst) / rate seconds (minus timer slack).
    expect(busiest(times, 1_000)).toBeLessThanOrEqual(LIMIT.burst + LIMIT.per_second);
    const span = Math.max(...times) - Math.min(...times);
    const floor = ((2 * perChild - LIMIT.burst) / LIMIT.per_second) * 1_000;
    expect(span).toBeGreaterThanOrEqual(floor - 300);
  }, 120_000);
});

describe('channel circuit breaker (T-212)', () => {
  it('opens after consecutive failures, sends one probe, closes on success, sends each once', async () => {
    const openMs = 1_500;
    const throttle = channelThrottle({ valkey, failureThreshold: 3, openMs, probeMs: 5_000 });
    const deps = { pool, kek, baseUrls: { bale: baleUrl }, throttle };
    const requests = [1, 2, 3, 4].map((n) => request(breakerAccount, '2001', `breaker ${n}`));
    const [first, second, third, fourth] = requests as [BotSend, BotSend, BotSend, BotSend];
    down = true;
    const failedBefore = failedCalls;

    // Two failures are ordinary errors (the consumer retries them); the third opens the breaker.
    await expect(sendBot(deps, first)).rejects.not.toBeInstanceOf(DeferredError);
    await expect(sendBot(deps, second)).rejects.not.toBeInstanceOf(DeferredError);
    await expect(sendBot(deps, third)).rejects.toBeInstanceOf(DeferredError);
    // Open: deferred without reaching the provider.
    const deferred = await sendBot(deps, fourth).catch((error: unknown) => error);
    expect(deferred).toBeInstanceOf(DeferredError);
    expect((deferred as DeferredError).delayMs).toBeLessThanOrEqual(openMs + 250);
    expect(failedCalls - failedBefore).toBe(3);

    // Half-open while still down: of two concurrent sends exactly one reaches the provider.
    await new Promise((done) => setTimeout(done, openMs + 100));
    const results = await Promise.allSettled([sendBot(deps, first), sendBot(deps, second)]);
    expect(results.every((result) => result.status === 'rejected')).toBe(true);
    expect(failedCalls - failedBefore).toBe(4);
    await expect(sendBot(deps, third)).rejects.toBeInstanceOf(DeferredError); // reopened

    // Recovered: after the open period the probe succeeds and the rest follow.
    down = false;
    await new Promise((done) => setTimeout(done, openMs + 100));
    for (const send of requests) expect(await sendBot(deps, send)).toBe('sent');
    for (const send of requests) expect(await sendBot(deps, send)).toBe('duplicate');
    const texts = sent.filter((row) => row.text.startsWith('breaker ')).map((row) => row.text);
    expect(texts.sort()).toEqual(['breaker 1', 'breaker 2', 'breaker 3', 'breaker 4']);
    expect(failedCalls - failedBefore).toBe(4);
  }, 60_000);
});
