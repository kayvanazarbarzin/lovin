// Channel account admin API (T-202, ADR-005 §Channel 7, AT-14): list, create, new version, test-and-
// activate, rollback. Credentials are write-only: they are sealed into a per-version secret and only
// the fingerprint is ever shown. Out of scope = 404 + audit; creating needs a tenant-wide grant.
// T-551: a plugin enabled for the tenant whose manifest declares a channel adapter can drive an
// account; `/channels/plugin-drivers` lists them, since `/admin/plugins` needs `iam.role.manage`.
import { grantsOf, type Access } from '@lavin/authz';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit } from '../audit/index.ts';
import { adapterPlugin, adapterPlugins, adapterPluginView } from '../plugin-drivers/index.ts';
import {
  addVersion,
  CONFIGURE,
  createAccount,
  findAccount,
  listAccounts,
  storeInboundSecret,
  VIEW,
  type AccountRow,
  type NewAccount,
} from './accounts.ts';
import type { Actor } from './changes.ts';
import {
  actorOf,
  channelPlugin,
  credentialText,
  lockedAccount,
  toView,
  webhookBase,
  type ChannelOptions,
} from './http.ts';
import * as schema from './schema.ts';
import { isSmsDefinition, smsUpdateRefusal, smsUrlRefusal } from './sms-panel.ts';
import { testRoute } from './test-route.ts';
import { rollback } from './versions.ts';

function readRoutes(options: ChannelOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const routeSchema = { tags: ['channels'], response: { 200: schema.accountView.array() } };
    app.get(
      '/channels/accounts',
      { config: { permission: VIEW }, schema: routeSchema },
      async (request) => {
        const base = await webhookBase(options);
        const rows = await listAccounts(options.pool, request.access as Access);
        return rows.map((row) => toView(row, base));
      },
    );
    const driversSchema = { tags: ['channels'], response: { 200: adapterPluginView.array() } };
    const config = { permission: CONFIGURE } as const;
    app.get('/channels/plugin-drivers', { config, schema: driversSchema }, (request) =>
      adapterPlugins(options.pool, (request.access as Access).tenantId, 'channel'),
    );
  };
}

type CreateRequest = FastifyRequest<{ Body: z.infer<typeof schema.createBody> }>;

/** The create input; null after a sent 422 when the named plugin cannot drive a channel. */
async function newAccount(
  options: ChannelOptions,
  context: { request: CreateRequest; reply: FastifyReply; tenantId: string },
): Promise<NewAccount | null> {
  const body = context.request.body;
  if (body.provider === 'sms_http') {
    const refusal = await smsUrlRefusal(options, body.credentials);
    if (refusal) {
      await sendProblem(context.request, context.reply, { status: 422, code: refusal });
      return null;
    }
    const { credentials, ...rest } = body;
    return { ...rest, mode: credentials.inbound.mode, credential: credentialText(credentials) };
  }
  if (body.provider !== 'plugin') {
    const { credentials, ...rest } = body;
    return { ...rest, credential: credentialText(credentials) };
  }
  const { credentials, ...rest } = body;
  const plugin = await channelPlugin(options, { ...context, pluginId: body.plugin_id });
  if (!plugin) return null;
  const { signing_secret, webhook_secret } = credentials;
  return { ...rest, credential: signing_secret, webhook_secret };
}

function createRoute(options: ChannelOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const routeSchema = {
      tags: ['channels'],
      body: schema.createBody,
      response: { 201: schema.accountView },
    };
    const config = { permission: CONFIGURE } as const;
    app.post('/channels/accounts', { config, schema: routeSchema }, async (request, reply) => {
      const actor = actorOf(request);
      const tenantWide = grantsOf(actor?.access as Access, CONFIGURE)?.some((g) => g.length === 0);
      if (!actor || !tenantWide)
        return sendDenied(options.audit, request, reply, { status: 403, action: CONFIGURE });
      const tenantId = actor.access.tenantId;
      const input = await newAccount(options, { request, reply, tenantId });
      if (!input) return reply;
      const account = await transaction(options.pool, async (tx) => {
        const id = await createAccount(tx, { actor, kek: options.kek }, input);
        return findAccount(tx, { access: actor.access, id, permission: CONFIGURE });
      });
      if (!account) throw new Error('created channel account not readable');
      return reply.code(201).send(toView(account, await webhookBase(options)));
    });
  };
}

type UpdateBody = z.infer<typeof schema.updateBody>;
type Credentials = NonNullable<UpdateBody['credentials']>;
function credentialKind(credentials: Credentials) {
  if ('token' in credentials) return 'bot';
  if ('from' in credentials) return 'email';
  if (isSmsDefinition(credentials)) return 'sms_http';
  return 'api_key' in credentials ? 'kavenegar' : 'plugin';
}
const OWN_KIND = new Set(['email', 'plugin', 'kavenegar', 'sms_http']);
const providerKind = (provider: AccountRow['provider']) =>
  OWN_KIND.has(provider) ? provider : 'bot';

type Transaction = Parameters<typeof addVersion>[0];

/** Why the body cannot make a new version of this account (422 code), or null. */
async function updateRefusal(
  tx: Transaction,
  input: { options: ChannelOptions; account: AccountRow; body: UpdateBody },
) {
  const { options, account, body } = input;
  if (body.credentials && credentialKind(body.credentials) !== providerKind(account.provider))
    return 'CREDENTIALS_MISMATCH';
  if (account.provider === 'kavenegar' && body.mode === 'webhook') return 'MODE_NOT_SUPPORTED';
  if (account.provider === 'sms_http')
    return smsUpdateRefusal(options, { mode: account.mode, body });
  if (!account.plugin_id) return null;
  if (body.mode === 'polling') return 'MODE_NOT_SUPPORTED';
  const plugin = await adapterPlugin(tx, {
    tenantId: account.tenant_id,
    pluginId: account.plugin_id,
    kind: 'channel',
  });
  return typeof plugin === 'string' ? plugin : null;
}

/** The version's credential, and a plugin's new webhook secret. */
function secretsOf(credentials: Credentials | undefined): {
  credential?: string;
  webhook?: string;
} {
  if (!credentials) return {};
  if (!('signing_secret' in credentials || 'webhook_secret' in credentials))
    return { credential: credentialText(credentials) };
  const { signing_secret: credential, webhook_secret: webhook } = credentials;
  return { ...(credential ? { credential } : {}), ...(webhook ? { webhook } : {}) };
}

/** Replaces a plugin account's webhook secret at once (it has no versions), audited as a secret
 * rotation: the version history does not show it. */
async function replaceWebhookSecret(
  tx: Transaction,
  context: { options: ChannelOptions; actor: Actor },
  input: { account: AccountRow; secret: string },
) {
  const { options, actor } = context;
  const { account, secret } = input;
  await storeInboundSecret(tx, options.kek, {
    tenantId: account.tenant_id,
    accountId: account.id,
    secret,
  });
  await writeAudit(tx, {
    tenant_id: account.tenant_id,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: CONFIGURE,
    entity_type: 'secret',
    entity_id: `chnl.account.${account.id}.inbound`,
    changes: {},
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
}

/** An SMS panel definition sets the mode it receives by. */
const smsMode = (body: UpdateBody) =>
  body.credentials && isSmsDefinition(body.credentials) ? body.credentials.inbound.mode : undefined;

/** The new version, and a plugin's new webhook secret. */
async function updateAccount(
  tx: Transaction,
  context: { options: ChannelOptions; actor: Actor },
  input: { account: AccountRow; body: UpdateBody },
) {
  const { options, actor } = context;
  const { account, body } = input;
  const { credential, webhook } = secretsOf(body.credentials);
  if (webhook) await replaceWebhookSecret(tx, context, { account, secret: webhook });
  const version = {
    display_name: body.display_name,
    mode: smsMode(body) ?? body.mode ?? account.mode,
    ...(credential ? { credential } : {}),
  };
  await addVersion(tx, { actor, kek: options.kek, account }, version);
}

function updateRoute(options: ChannelOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const routeSchema = {
      tags: ['channels'],
      params: schema.idParams,
      body: schema.updateBody,
      response: { 200: schema.accountView },
    };
    const config = { permission: CONFIGURE } as const;
    app.put('/channels/accounts/:id', { config, schema: routeSchema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor)
        return sendDenied(options.audit, request, reply, { status: 403, action: CONFIGURE });
      return transaction(options.pool, async (tx) => {
        const account = await lockedAccount(options, { tx, request, reply });
        if (!account) return reply;
        const refusal = await updateRefusal(tx, { options, account, body: request.body });
        if (refusal) return sendProblem(request, reply, { status: 422, code: refusal });
        await updateAccount(tx, { options, actor }, { account, body: request.body });
        const updated = await findAccount(tx, { ...actor, id: account.id, permission: CONFIGURE });
        return toView(updated ?? account, await webhookBase(options));
      });
    });
  };
}

function rollbackRoute(options: ChannelOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const routeSchema = {
      tags: ['channels'],
      params: schema.idParams,
      body: schema.rollbackBody,
      response: { 200: schema.accountView },
    };
    const config = { permission: CONFIGURE } as const;
    const path = '/channels/accounts/:id/rollback';
    app.post(path, { config, schema: routeSchema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor)
        return sendDenied(options.audit, request, reply, { status: 403, action: CONFIGURE });
      return transaction(options.pool, async (tx) => {
        const account = await lockedAccount(options, { tx, request, reply });
        if (!account) return reply;
        if (!(await rollback(tx, { actor, account }, request.body.version)))
          return sendProblem(request, reply, { status: 409, code: 'VERSION_NOT_RESTORABLE' });
        const updated = await findAccount(tx, { ...actor, id: account.id, permission: CONFIGURE });
        return toView(updated ?? account, await webhookBase(options));
      });
    });
  };
}

export type { ChannelOptions };

export function channelRoutes(options: ChannelOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(readRoutes(options));
    await app.register(createRoute(options));
    await app.register(updateRoute(options));
    await app.register(testRoute(options));
    await app.register(rollbackRoute(options));
  };
}
