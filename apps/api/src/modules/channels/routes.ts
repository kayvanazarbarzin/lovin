// Channel account admin API (T-202, ADR-005 §Channel 7, AT-14): list, create, new version, test-and-
// activate, rollback. Credentials are write-only: they are sealed into a per-version secret and only
// the fingerprint is ever shown. Out of scope = 404 + audit; creating needs a tenant-wide grant.
import { grantsOf, type Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import {
  addVersion,
  CONFIGURE,
  createAccount,
  findAccount,
  listAccounts,
  VIEW,
} from './accounts.ts';
import {
  actorOf,
  credentialText,
  lockedAccount,
  toView,
  webhookBase,
  type ChannelOptions,
} from './http.ts';
import * as schema from './schema.ts';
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
  };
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
      const { credentials, ...body } = request.body;
      const credential = credentialText(credentials);
      const account = await transaction(options.pool, async (tx) => {
        const id = await createAccount(tx, { actor, kek: options.kek }, { ...body, credential });
        return findAccount(tx, { access: actor.access, id, permission: CONFIGURE });
      });
      if (!account) throw new Error('created channel account not readable');
      return reply.code(201).send(toView(account, await webhookBase(options)));
    });
  };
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
      const { credentials, ...body } = request.body;
      return transaction(options.pool, async (tx) => {
        const account = await lockedAccount(options, { tx, request, reply });
        if (!account) return reply;
        if (credentials && 'token' in credentials === (account.provider === 'email'))
          return sendProblem(request, reply, { status: 422, code: 'CREDENTIALS_MISMATCH' });
        const input = {
          display_name: body.display_name,
          mode: body.mode ?? account.mode,
          ...(credentials ? { credential: credentialText(credentials) } : {}),
        };
        await addVersion(tx, { actor, kek: options.kek, account }, input);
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
