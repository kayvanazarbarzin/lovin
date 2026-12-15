// POST /channels/accounts/{id}/test (AT-14): tests the newest pending version through the channel
// connector, outside any transaction (it is network I/O), then applies the result under the account
// lock. A version that stopped being pending meanwhile → 409, nothing changes. T-551: a plugin
// account is tested by its adapter's `/health` and `/capabilities`, signed with the version's
// signing secret; the verified capabilities are those the manifest declares and the plugin offers.
// T-531: a Kavenegar account is tested at Kavenegar itself (fixed host, no tenant proxy); an
// admin-defined SMS panel at its own URLs (address guard, no tenant proxy).
import {
  proxyDispatcher,
  TESTABLE_PROVIDERS,
  testConnection,
  type CapabilityMatrix,
  type ConnectionTestResult,
  type TestableProvider,
} from '@lavin/channel-gateway';
import type { Access } from '@lavin/authz';
import { adapterBaseUrl, probeAdapter } from '@lavin/http';
import { readIntegrationEndpoints, readSecret } from '@lavin/settings';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AdapterPlugin } from '../plugin-drivers/index.ts';
import { CONFIGURE, findAccount, type AccountRow } from './accounts.ts';
import type { Actor } from './changes.ts';
import {
  actorOf,
  channelPlugin,
  lockedAccount,
  toView,
  webhookBase,
  type ChannelOptions,
} from './http.ts';
import * as schema from './schema.ts';
import { applyTest, pendingVersion, type PendingVersion } from './versions.ts';

/** A failed plugin test keeps its version pending (T-551). */
type TestState = 'active' | 'failed' | 'pending';

const testable = (provider: string): provider is TestableProvider =>
  (TESTABLE_PROVIDERS as readonly string[]).includes(provider);

async function runTest(
  options: ChannelOptions,
  input: {
    account: AccountRow;
    provider: TestableProvider;
    pending: PendingVersion;
    recipient?: string | undefined;
    channel?: string | undefined;
  },
) {
  const { account, provider, pending, recipient, channel } = input;
  const address = { tenantId: account.tenant_id, name: pending.credential_name };
  const credential = await readSecret(options.pool, options.kek, address);
  if (!credential) throw new Error('channel account credential missing');
  if (provider === 'email' || provider === 'sms_http') {
    const internalHosts = options.connection?.internalHosts ?? [];
    return testConnection({
      provider,
      credential,
      internalHosts,
      ...(recipient ? { recipient } : {}),
    });
  }
  if (provider === 'kavenegar') {
    const baseUrl = options.connection?.baseUrls?.kavenegar;
    const extra = { ...(recipient ? { recipient } : {}), ...(baseUrl ? { baseUrl } : {}) };
    return testConnection({ provider, credential, ...extra });
  }
  const active = (await readIntegrationEndpoints(options.pool)).botApiUrls[provider];
  const baseUrl = active ?? options.connection?.baseUrls?.[provider];
  const dispatcher = await proxyDispatcher(options, account.tenant_id, provider);
  return testConnection({
    provider,
    credential,
    ...(recipient ? { recipient } : {}),
    ...(channel ? { channel } : {}),
    ...(baseUrl ? { baseUrl } : {}),
    ...(dispatcher ? { dispatcher } : {}),
  });
}

/** A plugin account's test: its adapter, signed with the pending version's signing secret. */
async function runPluginTest(
  options: ChannelOptions,
  input: { account: AccountRow; pending: PendingVersion; plugin: AdapterPlugin },
): Promise<ConnectionTestResult> {
  const { account, pending, plugin } = input;
  const address = { tenantId: account.tenant_id, name: pending.credential_name };
  const secret = await readSecret(options.pool, options.kek, address);
  if (!secret) throw new Error('channel account credential missing');
  const baseUrl = (options.pluginAdapterUrl ?? adapterBaseUrl)(plugin.id);
  const declared = plugin.capabilities;
  const probe = await probeAdapter(
    { baseUrl, account: account.id, secret },
    { kind: 'channel', declared },
  );
  const at = new Date().toISOString();
  const capabilities: CapabilityMatrix = {};
  for (const name of declared) {
    const verified = probe.ok && probe.verified.includes(name);
    capabilities[name as keyof CapabilityMatrix] = {
      supported: true,
      verified_at: verified ? at : null,
    };
  }
  const { ok, latency_ms, checks } = probe;
  return { ok, latency_ms, checks, capabilities };
}

type TestRequest = FastifyRequest<{ Params: { id: string } }>;

/** Applies the result under the account lock; the version must still be pending. */
function applyResult(
  options: ChannelOptions,
  input: {
    request: TestRequest;
    reply: FastifyReply;
    actor: Actor;
    version: number;
    result: ConnectionTestResult;
  },
) {
  const { request, reply, actor, version, result } = input;
  return transaction(options.pool, async (tx) => {
    const locked = await lockedAccount(options, { tx, request, reply });
    if (!locked) return reply;
    if (!(await applyTest(tx, { actor, account: locked, version }, result)))
      return sendProblem(request, reply, { status: 409, code: 'VERSION_CHANGED' });
    const id = locked.id;
    const updated = await findAccount(tx, { access: actor.access, id, permission: CONFIGURE });
    const { ok, latency_ms, checks } = result;
    const state: TestState = ok ? 'active' : locked.plugin_id ? 'pending' : 'failed';
    const view = toView(updated ?? locked, await webhookBase(options));
    return { ok, latency_ms, checks, version, state, account: view };
  });
}

export function testRoute(options: ChannelOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const routeSchema = {
      tags: ['channels'],
      params: schema.idParams,
      body: schema.testBody,
      response: { 200: schema.testResult },
    };
    const config = { permission: CONFIGURE } as const;
    const path = '/channels/accounts/:id/test';
    app.post(path, { config, schema: routeSchema }, async (request, reply) => {
      const actor = actorOf(request);
      const access = request.access as Access;
      const id = request.params.id;
      const account = await findAccount(options.pool, { access, id, permission: CONFIGURE });
      if (!actor || !account)
        return sendDenied(options.audit, request, reply, { status: 404, action: CONFIGURE });
      const provider = account.provider;
      const pluginId = account.plugin_id;
      if (!pluginId && !testable(provider))
        return sendProblem(request, reply, { status: 422, code: 'UNSUPPORTED_CAPABILITY' });
      const plugin = pluginId
        ? await channelPlugin(options, { request, reply, tenantId: account.tenant_id, pluginId })
        : undefined;
      if (plugin === null) return reply;
      const pending = await pendingVersion(options.pool, account.id);
      if (!pending) return sendProblem(request, reply, { status: 409, code: 'NO_PENDING_VERSION' });
      const result = plugin
        ? await runPluginTest(options, { account, pending, plugin })
        : await runTest(options, {
            account,
            provider: provider as TestableProvider,
            pending,
            recipient: request.body.test_recipient,
            channel: request.body.test_channel,
          });
      return applyResult(options, { request, reply, actor, version: pending.version, result });
    });
  };
}
