// @integration — T-551 against a stub plugin: an admin creates a channel account driven by a plugin,
// tests it through the plugin's signed `/health` and `/capabilities` and gets it active with the
// declared capabilities verified; the channel gateway then sends one message through it. An unknown
// plugin, one switched off for the tenant and one without a channel adapter get 422. An unreachable
// plugin, a wrong secret or a missing capability fails the test and the version stays pending (a
// later test can pass). A new signing secret takes effect once its version passes; a new webhook
// secret at once (the old one is refused). Allow / deny / cross-team per changed route; no secret
// anywhere.
import { randomUUID } from 'node:crypto';
import { sendBot, webhookServer } from '@lavin/channel-gateway';
import { signatureHeaders } from '@lavin/http';
import { readSecret } from '@lavin/settings';
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  leakTexts,
  newSecret,
  startPluginAdmin,
  type PluginAdmin,
} from './test-support/plugin-admin.ts';
import { switchPlugin } from './test-support/plugin-adapter.ts';

disableRyukOnWindows();
let harness: PluginAdmin;
const SIGNING = newSecret();
const WEBHOOK = newSecret();
const NEXT_WEBHOOK = newSecret();
const NEXT_SIGNING = newSecret();
const secrets = [SIGNING, WEBHOOK, NEXT_WEBHOOK, NEXT_SIGNING];

beforeAll(async () => {
  harness = await startPluginAdmin();
}, 300_000);
afterAll(async () => harness?.close());

interface Account {
  id: string;
  status: string;
  version: number;
  pending_version: number | null;
  plugin_id?: string;
  webhook_path?: string;
  capabilities: Record<string, { verified_at?: string | null }>;
}

const create = (who = harness.people.admin, extra: object = {}) =>
  harness.call(who, {
    method: 'POST',
    url: '/channels/accounts',
    payload: {
      provider: 'plugin',
      plugin_id: 'acme.sms',
      display_name: 'پیامک',
      business_unit_id: harness.ids.unitA,
      credentials: { signing_secret: SIGNING, webhook_secret: WEBHOOK },
      ...extra,
    },
  });
const test = (id: string, who = harness.people.admin) =>
  harness.call(who, { method: 'POST', url: `/channels/accounts/${id}/test`, payload: {} });
const update = (id: string, payload: object, who = harness.people.admin) =>
  harness.call(who, { method: 'PUT', url: `/channels/accounts/${id}`, payload });
const versionStates = async (id: string) =>
  (
    await harness.pool.query<{ state: string }>(
      'SELECT state FROM chnl.account_version WHERE account_id = $1 ORDER BY version',
      [id],
    )
  ).rows.map((row) => row.state);

describe('plugin channel accounts (T-551)', () => {
  it('lists the plugins an admin may pick: enabled here, with a channel adapter', async () => {
    const list = await harness.call(harness.people.admin, { url: '/channels/plugin-drivers' });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual([
      expect.objectContaining({ id: 'acme.dark', capabilities: ['text'] }),
      expect.objectContaining({ id: 'acme.sms', capabilities: ['text', 'webhook'] }),
    ]);
    const stranger = await harness.call(harness.people.stranger, {
      url: '/channels/plugin-drivers',
    });
    expect(stranger.json()).toEqual([]);
    const unit = await harness.call(harness.people.unitAdmin, { url: '/channels/plugin-drivers' });
    expect(unit.statusCode).toBe(200);
    const viewer = await harness.call(harness.people.viewer, { url: '/channels/plugin-drivers' });
    expect(viewer.statusCode).toBe(403);
  });

  it('create → test → active; the gateway sends through the account', async () => {
    harness.stub.secrets.add(SIGNING);
    harness.stub.offered.channel = ['text', 'media', 'webhook'];
    const created = await create();
    expect(created.statusCode).toBe(201);
    const account = created.json<Account>();
    expect(account).toMatchObject({ status: 'disabled', version: 0, pending_version: 1 });
    expect(account.plugin_id).toBe('acme.sms');
    expect(account.webhook_path).toMatch(/^\/api\/v1\/channels\/plugin\/webhook\/[\w-]{43}$/);
    const tested = await test(account.id);
    expect(tested.statusCode).toBe(200);
    expect(tested.json()).toMatchObject({ ok: true, state: 'active', version: 1 });
    const active = tested.json<{ account: Account }>().account;
    expect(active).toMatchObject({ status: 'active', version: 1, pending_version: null });
    expect(Object.keys(active.capabilities).sort()).toEqual(['text', 'webhook']);
    expect(active.capabilities.text?.verified_at).toBeTruthy();
    const name = `chnl.account.${account.id}.inbound`;
    const address = { tenantId: harness.ids.tenant, name };
    expect(await readSecret(harness.pool, harness.kek, address)).toBe(WEBHOOK);

    const deps = {
      pool: harness.pool,
      kek: harness.kek,
      pluginAdapterUrl: harness.pluginAdapterUrl,
    };
    const send = {
      channel: 'plugin' as const,
      account_id: account.id,
      chat_id: '+989121234567',
      text: 'سلام',
      client_msg_id: randomUUID(),
    };
    expect(await sendBot(deps, send)).toBe('sent');
    expect(harness.stub.sends).toEqual([expect.objectContaining({ text: 'سلام' })]);

    // The webhook secret has no versions: a new value applies at once.
    const next = await update(account.id, {
      display_name: 'پیامک',
      credentials: { webhook_secret: NEXT_WEBHOOK },
    });
    expect(next.statusCode).toBe(200);
    expect(await readSecret(harness.pool, harness.kek, address)).toBe(NEXT_WEBHOOK);
  });

  it('rotation: a signing secret through a tested version, a webhook secret at once', async () => {
    const account = (await create()).json<Account>();
    expect((await test(account.id)).json()).toMatchObject({ ok: true, state: 'active' });
    const gateway = webhookServer({ pool: harness.pool, kek: harness.kek });
    const alias = account.webhook_path?.split('/').at(-1) ?? '';
    const inbound = (secret: string, id: string) => {
      const path = `/api/v1/channels/plugin/webhook/${alias}`;
      const message = { chat_id: '+989121234567', message_id: id, sender_id: 'c', text: 'سلام' };
      const body = JSON.stringify({ messages: [{ ...message, date: 1_700_000_000 }] });
      const headers = signatureHeaders(secret, { method: 'POST', path, body });
      const json = { 'content-type': 'application/json' };
      return gateway.inject({ method: 'POST', url: path, headers: { ...json, ...headers }, body });
    };
    expect((await inbound(WEBHOOK, 'm1')).statusCode).toBe(200);
    await update(account.id, {
      display_name: 'پیامک',
      credentials: { webhook_secret: NEXT_WEBHOOK },
    });
    expect((await inbound(WEBHOOK, 'm2')).statusCode).toBe(401);
    expect((await inbound(NEXT_WEBHOOK, 'm3')).statusCode).toBe(200);
    const audited = await harness.pool.query(
      "SELECT 1 FROM logs.audit_event WHERE entity_type = 'secret' AND entity_id = $1",
      [`chnl.account.${account.id}.inbound`],
    );
    expect(audited.rowCount).toBe(1);
    await gateway.close();

    harness.stub.secrets.add(NEXT_SIGNING);
    harness.stub.secrets.delete(SIGNING);
    await update(account.id, {
      display_name: 'پیامک',
      credentials: { signing_secret: NEXT_SIGNING },
    });
    expect((await test(account.id)).json()).toMatchObject({
      ok: true,
      state: 'active',
      version: 3,
    });
    const deps = {
      pool: harness.pool,
      kek: harness.kek,
      pluginAdapterUrl: harness.pluginAdapterUrl,
    };
    const send = { channel: 'plugin' as const, account_id: account.id, chat_id: '+98912' };
    expect(await sendBot(deps, { ...send, text: 'تازه', client_msg_id: randomUUID() })).toBe(
      'sent',
    );
    expect(harness.stub.sends.at(-1)).toMatchObject({ text: 'تازه' });
    harness.stub.secrets.add(SIGNING);
  });

  it('an unknown, switched-off or non-channel plugin gets 422', async () => {
    const codes = async (pluginId: string) =>
      (await create(harness.people.admin, { plugin_id: pluginId })).json<{ code: string }>().code;
    expect(await codes('acme.none')).toBe('PLUGIN_NOT_FOUND');
    expect(await codes('acme.off')).toBe('PLUGIN_NOT_ENABLED');
    expect(await codes('acme.crm')).toBe('PLUGIN_ADAPTER_MISSING');
    expect(await codes('acme.pbx')).toBe('PLUGIN_ADAPTER_MISSING');
  });

  it('unreachable, wrong secret, capability gap: the test fails and the version stays pending', async () => {
    const dark = (await create(harness.people.admin, { plugin_id: 'acme.dark' })).json<Account>();
    const unreachable = await test(dark.id);
    expect(unreachable.json()).toMatchObject({
      ok: false,
      state: 'pending',
      checks: [{ name: 'plugin.health', ok: false, detail: 'unreachable' }],
      account: { status: 'disabled', version: 0, pending_version: 1 },
    });
    expect(await versionStates(dark.id)).toEqual(['pending']);

    const other = newSecret();
    const account = (
      await create(harness.people.admin, {
        credentials: { signing_secret: other, webhook_secret: newSecret() },
      })
    ).json<Account>();
    expect((await test(account.id)).json()).toMatchObject({
      ok: false,
      checks: [{ name: 'plugin.health', detail: 'refused' }],
    });
    harness.stub.secrets.add(other);
    harness.stub.offered.channel = ['text'];
    expect((await test(account.id)).json()).toMatchObject({
      ok: false,
      checks: [{ ok: true }, { name: 'plugin.capabilities', detail: 'missing:webhook' }],
      account: { pending_version: 1, version: 0 },
    });
    expect(await versionStates(account.id)).toEqual(['pending']);
    harness.stub.offered.channel = ['text', 'webhook'];
    expect((await test(account.id)).json()).toMatchObject({ ok: true, state: 'active' });
  });

  it('a plugin switched off later: no new version, no test (422)', async () => {
    const account = (await create()).json<Account>();
    const off = { tenantId: harness.ids.tenant, pluginId: 'acme.sms', enabled: false };
    await switchPlugin(harness.pool, off);
    expect((await test(account.id)).json()).toMatchObject({ code: 'PLUGIN_NOT_ENABLED' });
    const next = await update(account.id, { display_name: 'تازه' });
    expect(next.json()).toMatchObject({ code: 'PLUGIN_NOT_ENABLED' });
    await switchPlugin(harness.pool, { ...off, enabled: true });
    const mismatch = await update(account.id, {
      display_name: 'تازه',
      credentials: { token: '123:abcdefghijklmnop' },
    });
    expect(mismatch.json()).toMatchObject({ code: 'CREDENTIALS_MISMATCH' });
    const polling = await update(account.id, { display_name: 'تازه', mode: 'polling' });
    expect(polling.json()).toMatchObject({ code: 'MODE_NOT_SUPPORTED' });
  });

  it('deny and cross-team: viewer 403, unit-B admin 403 on create and 404 on unit A rows', async () => {
    const { viewer, unitAdmin, stranger } = harness.people;
    const account = (await create()).json<Account>();
    expect((await create(viewer)).statusCode).toBe(403);
    expect((await create(unitAdmin)).statusCode).toBe(403);
    expect((await update(account.id, { display_name: 'x' }, viewer)).statusCode).toBe(403);
    expect((await test(account.id, viewer)).statusCode).toBe(403);
    for (const who of [unitAdmin, stranger]) {
      expect((await update(account.id, { display_name: 'x' }, who)).statusCode).toBe(404);
      expect((await test(account.id, who)).statusCode).toBe(404);
      const list = await harness.call(who, { url: '/channels/accounts' });
      expect(list.json<Account[]>().map((item) => item.id)).not.toContain(account.id);
    }
  });

  it('no secret in any response, log line, audit row or outbox event', async () => {
    const texts = await leakTexts(harness);
    for (const secret of secrets) expect(texts).not.toContain(secret);
  });
});
