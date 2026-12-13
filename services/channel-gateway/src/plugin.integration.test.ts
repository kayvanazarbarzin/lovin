// @integration — T-548 on a migrated database and Valkey: a stub plugin as a channel driver over the
// HTTP adapter contract (docs/api/plugin-adapter.yaml). It sends and receives one message end to
// end; a capability the manifest does not declare is refused without calling the plugin; repeated
// failed health checks open that plugin's breaker (once per pass, cleared by a good check) while a
// second plugin keeps sending; a wrong signature is refused before the body is parsed; while the
// plugin is disabled for the tenant its account is off.
import { randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { DeferredError } from '@lavin/events';
import { signatureHeaders } from '@lavin/http';
import { kekFromBytes, storeSecret } from '@lavin/settings';
import {
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  startValkey,
  withClient,
  type LavinDatabase,
  type StartedValkey,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import {
  BotAccountError,
  channelThrottle,
  checkChannelHealth,
  sendBot,
  webhookServer,
  type BotSend,
  type BotSendDeps,
} from './index.ts';
import {
  addPluginAccount,
  installTestPlugin,
  startStubPlugin,
  type StubPlugin,
} from './test-support/plugin.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const PLUGIN = 'acme.sms';
/** A second plugin whose account's secret is revoked during the breaker test: a fault on Lavin's
 * side, which must not count against the plugin. */
const CHAT = 'acme.chat';
const other = randomUUID();
const account = randomUUID();
const alias = randomBytes(32).toString('base64url');
/** Second account of the same plugin whose `webhook` capability was never verified. */
const quiet = randomUUID();
const quietAlias = randomBytes(32).toString('base64url');
const OUT_SECRET = randomBytes(32).toString('base64url');
const IN_SECRET = randomBytes(32).toString('base64url');
const VERIFIED_AT = '2026-12-01T00:00:00Z';
// `media` is verified on the account but not declared by the manifest: still off.
const MATRIX = {
  text: { supported: true, verified_at: VERIFIED_AT },
  media: { supported: true, verified_at: VERIFIED_AT },
  webhook: { supported: true, verified_at: VERIFIED_AT },
};
const kek = kekFromBytes(randomBytes(32));
const plugin: StubPlugin = { down: new Set(), offered: ['text', 'webhook'], sends: [] };
let database: LavinDatabase;
let valkeyServer: StartedValkey;
let valkey: Redis;
let pool: pg.Pool;
let app: FastifyInstance;
let stub: Server;
let deps: BotSendDeps;

async function addAccounts() {
  const secrets = { credential: 'chnl.plugin_out', webhook: 'chnl.plugin_in' };
  const common = { tenantId: tenant, pluginId: PLUGIN, secrets };
  await addPluginAccount(pool, { ...common, id: account, alias, matrix: MATRIX });
  const text = { text: MATRIX.text };
  await addPluginAccount(pool, { ...common, id: quiet, alias: quietAlias, matrix: text });
  await addPluginAccount(pool, {
    ...common,
    id: other,
    alias: randomBytes(32).toString('base64url'),
    pluginId: CHAT,
    matrix: text,
    secrets: { ...secrets, credential: 'chnl.chat_out' },
  });
}

beforeAll(async () => {
  [database, valkeyServer] = await Promise.all([startLavinDatabase(), startValkey()]);
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool({ ...database.app, max: 6 });
  valkey = new Redis(valkeyServer);
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'pl', 'Plugin')", [
    tenant,
  ]);
  await installTestPlugin(pool, tenant, PLUGIN);
  await installTestPlugin(pool, tenant, CHAT);
  await storeSecret(pool, kek, { tenantId: tenant, name: 'chnl.plugin_out' }, OUT_SECRET);
  await storeSecret(pool, kek, { tenantId: tenant, name: 'chnl.chat_out' }, OUT_SECRET);
  await storeSecret(pool, kek, { tenantId: tenant, name: 'chnl.plugin_in' }, IN_SECRET);
  await addAccounts();
  const started = await startStubPlugin(plugin, OUT_SECRET);
  stub = started.server;
  const throttle = channelThrottle({ valkey, failureThreshold: 3, openMs: 60_000 });
  deps = { pool, kek, throttle, pluginAdapterUrl: () => started.url };
  app = webhookServer({ pool, kek });
});

afterAll(async () => {
  await app?.close();
  stub?.close();
  valkey?.disconnect();
  await pool?.end();
  await Promise.all([database?.container.stop(), valkeyServer?.stop()]);
});

const send = (extra: Partial<BotSend> = {}): BotSend => ({
  channel: 'plugin',
  account_id: account,
  chat_id: '+989121234567',
  text: 'سلام از لاوین',
  client_msg_id: randomUUID(),
  ...extra,
});

/** A webhook call signed like the plugin does; `sign` overrides the secret, time or path. */
function postInbound(
  body: string,
  sign: { secret?: string; now?: number; alias?: string } | null = {},
  target = alias,
) {
  const path = `/api/v1/channels/plugin/webhook/${sign?.alias ?? target}`;
  const headers = sign
    ? signatureHeaders(sign.secret ?? IN_SECRET, { method: 'POST', path, body }, sign.now)
    : {};
  return app.inject({
    method: 'POST',
    url: `/api/v1/channels/plugin/webhook/${target}`,
    headers: { 'content-type': 'application/json', ...headers },
    payload: body,
  });
}

const inbound = (messageId: string) =>
  JSON.stringify({
    messages: [
      {
        chat_id: '+989121234567',
        message_id: messageId,
        sender_id: '+989121234567',
        text: 'پاسخ مشتری',
        date: Math.floor(Date.now() / 1000),
      },
    ],
  });

async function count(sql: string, values: unknown[] = []) {
  const { rows } = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, values);
  return rows[0]?.n;
}

describe('plugin channel driver (T-548)', () => {
  it('sends and receives one message end to end', async () => {
    const request = send();
    expect(await sendBot(deps, request)).toBe('sent');
    expect(plugin.sends).toEqual([
      {
        body: {
          client_msg_id: request.client_msg_id,
          to: '+989121234567',
          text: 'سلام از لاوین',
        },
        signed: true,
      },
    ]);
    const receipt = await pool.query<{ status: string; provider_ref: string }>(
      `SELECT r.status, r.provider_ref FROM chnl.delivery_receipt r
         JOIN chnl.message m ON m.id = r.message_id WHERE m.client_msg_id = $1
        ORDER BY r.status`,
      [request.client_msg_id],
    );
    expect(receipt.rows).toEqual([
      { status: 'queued', provider_ref: null },
      { status: 'sent', provider_ref: 'sms-1' },
    ]);
    // Repeating the request never reaches the plugin again.
    expect(await sendBot(deps, request)).toBe('duplicate');
    expect(plugin.sends).toHaveLength(1);

    const first = await postInbound(inbound('in-1'));
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ ok: true, stored: 1, duplicates: 0 });
    expect((await postInbound(inbound('in-1'))).json()).toEqual({
      ok: true,
      stored: 0,
      duplicates: 1,
    });
    expect(await count("chnl.message WHERE direction = 'in' AND account_id = $1", [account])).toBe(
      1,
    );
    const events = await pool.query<{ payload: { provider: string; account_id: string } }>(
      "SELECT payload FROM evnt.outbox WHERE event_type = 'message.received.v1'",
    );
    expect(events.rows.map((row) => row.payload)).toEqual([
      expect.objectContaining({ provider: 'plugin', account_id: account }),
    ]);
  });

  it('refuses capabilities the manifest does not declare, without calling the plugin', async () => {
    const before = plugin.sends.length;
    const attachment = { object_key: `${tenant}/a.png`, name: 'a.png', content_type: 'image/png' };
    expect(await sendBot(deps, send({ attachment }))).toBe('unsupported');
    expect(await sendBot(deps, send({ target: 'channel' }))).toBe('manual_handoff');
    expect(plugin.sends).toHaveLength(before);
    const errors = await pool.query<{ error: string }>(
      `SELECT r.error FROM chnl.delivery_receipt r JOIN chnl.message m ON m.id = r.message_id
        WHERE r.status IN ('unsupported', 'manual_handoff') ORDER BY r.error`,
    );
    expect(errors.rows.map((row) => row.error)).toEqual([
      'UNSUPPORTED_CAPABILITY: channel_post',
      'UNSUPPORTED_CAPABILITY: media',
    ]);
    // Inbound needs `webhook` verified on the account too: a signed call is refused with 403.
    const refused = await postInbound(inbound('in-q'), {}, quietAlias);
    expect(refused.statusCode).toBe(403);
    // A plugin that stops offering a declared capability reads as down at the next check.
    plugin.offered = ['text'];
    await checkChannelHealth(deps);
    const health = await pool.query<{ health: string; health_detail: string }>(
      'SELECT health, health_detail FROM chnl.account WHERE id = $1',
      [account],
    );
    expect(health.rows).toEqual([
      { health: 'down', health_detail: 'plugin does not offer webhook' },
    ]);
    plugin.offered = ['text', 'webhook'];
    await checkChannelHealth(deps);
  });

  it('refuses a wrong signature before it parses the body', async () => {
    const before = await count('chnl.message');
    const broken = '{not json';
    expect((await postInbound(broken, { secret: 'wrong' })).statusCode).toBe(401);
    expect((await postInbound(broken, null)).statusCode).toBe(401);
    expect((await postInbound(broken, { now: Date.now() - 600_000 })).statusCode).toBe(401);
    expect((await postInbound(broken, { alias: quietAlias })).statusCode).toBe(401);
    expect((await postInbound(inbound('in-2'), { secret: OUT_SECRET })).statusCode).toBe(401);
    // With a good signature the same bodies reach the parser and the schema.
    expect((await postInbound(broken)).statusCode).toBe(400);
    expect((await postInbound(JSON.stringify({ messages: [] }))).statusCode).toBe(400);
    expect((await postInbound(inbound('a:b'))).statusCode).toBe(400);
    expect((await postInbound(inbound('in-3'), {}, randomUUID())).statusCode).toBe(404);
    expect(await count('chnl.message')).toBe(before);
  });

  it('opens the breaker of the failing plugin only, after repeated failed health checks', async () => {
    const breaker = `lavin:chnl:breaker:${tenant}:plugin:${PLUGIN}`;
    const passes = async (n: number) => {
      for (let pass = 0; pass < n; pass++) expect(await checkChannelHealth(deps)).toBe(3);
    };
    await pool.query(
      "UPDATE conf.secret_ref SET revoked_at = now() WHERE tenant_id = $1 AND name = 'chnl.chat_out'",
      [tenant],
    );
    plugin.down = new Set([account, quiet]);
    // Two failing accounts of one plugin count once per pass; a good pass ends the run.
    await passes(2);
    expect(await valkey.hmget(breaker, 'failures', 'open_until')).toEqual(['2', null]);
    plugin.down = new Set();
    await passes(1);
    expect(await valkey.hget(breaker, 'failures')).toBe('0');
    plugin.down = new Set([account, quiet]);
    await passes(3);
    const health = await pool.query<{ id: string; health: string; health_detail: string }>(
      'SELECT id, health, health_detail FROM chnl.account WHERE id = ANY($1) ORDER BY id = $2',
      [[account, other], other],
    );
    expect(health.rows).toEqual([
      { id: account, health: 'down', health_detail: 'plugin GET /health: 503' },
      { id: other, health: 'down', health_detail: 'credential missing' },
    ]);
    const before = plugin.sends.length;
    const error = await sendBot(deps, send()).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DeferredError);
    expect((error as Error).message).toBe('plugin circuit open');
    expect(plugin.sends).toHaveLength(before);
    expect(await valkey.hget(breaker, 'open_until')).not.toBeNull();
    // The other plugin's missing secret never reached it: nothing counted, and it still sends.
    const chatBreaker = `lavin:chnl:breaker:${tenant}:plugin:${CHAT}`;
    const [failures, openUntil] = await valkey.hmget(chatBreaker, 'failures', 'open_until');
    expect([failures ?? '0', openUntil]).toEqual(['0', null]);
    await pool.query("UPDATE conf.secret_ref SET revoked_at = NULL WHERE name = 'chnl.chat_out'");
    expect(await sendBot(deps, send({ account_id: other }))).toBe('sent');
    expect(plugin.sends).toHaveLength(before + 1);
    plugin.down = new Set();
  });

  it('is off while the plugin is disabled for the tenant', async () => {
    await valkey.del(`lavin:chnl:breaker:${tenant}:plugin:${PLUGIN}`);
    await pool.query(
      `UPDATE conf.plugin_tenant SET enabled = false, role_id = NULL
        WHERE tenant_id = $1 AND plugin_id = $2`,
      [tenant, PLUGIN],
    );
    expect((await postInbound(inbound('in-4'))).statusCode).toBe(404);
    await expect(sendBot(deps, send())).rejects.toBeInstanceOf(BotAccountError);
    // Only the other plugin's account is still checked.
    expect(await checkChannelHealth(deps)).toBe(1);
  });
});
