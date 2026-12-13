// /plugins/ui* (T-547, ADR-012 §2 UI slots), for any signed-in person: the page origins and nav
// entries the web app needs, the frames of one slot with a context token each, and (for any
// principal, so a plugin can fetch it with its own token) the public keys of those tokens.
import type { Access } from '@lavin/authz';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import type { AuditStore } from '../audit/index.ts';
import type { ContextKeys } from './context-token.ts';
import {
  framesFor,
  holdsAny,
  managesPlugins,
  mayViewRecord,
  uiPlugins,
  type RecordCheck,
} from './slots.ts';
import * as schema from './ui-schema.ts';

export interface UiOptions extends RecordCheck {
  audit: AuditStore;
  keys: ContextKeys;
}

const config = { permission: 'authenticated' } as const;
const tags = ['plugins'];
const RECORD_PERMISSION = {
  lead: 'crm.lead.view',
  deal: 'crm.deal.view',
  case: 'support.case.view',
} as const;

function accessOf(request: FastifyRequest): Access {
  if (!request.access) throw new Error('permission guard did not run');
  return request.access;
}

async function uiView(options: UiOptions, access: Access) {
  const plugins = await uiPlugins(options.pool, access.tenantId);
  const nav = plugins.filter(
    (plugin) => access.userId && plugin.slots.includes('nav.entry') && holdsAny(access, plugin),
  );
  return {
    origins: [...new Set(plugins.map((plugin) => plugin.origin))],
    nav: nav.map((plugin) => ({ plugin_id: plugin.id, name: plugin.name })),
  };
}

/** A person only; settings for a plugin manager; a record panel only on a record they may see. */
async function slotFrames(
  options: UiOptions,
  request: FastifyRequest,
  reply: FastifyReply,
  query: z.infer<typeof schema.slotQuery>,
) {
  const access = accessOf(request);
  const { slot, record_id: recordId } = query;
  const userId = access.userId;
  if (!userId || (slot === 'settings.section' && !managesPlugins(access)))
    return sendDenied(options.audit, request, reply, { status: 403, action: 'iam.role.manage' });
  const plugins = (await uiPlugins(options.pool, access.tenantId)).filter(
    (plugin) => plugin.slots.includes(slot) && (slot !== 'nav.entry' || holdsAny(access, plugin)),
  );
  const type = schema.RECORD_SLOTS[slot];
  if (plugins.length > 0 && type && recordId) {
    if (!(await mayViewRecord(options, access, { type, id: recordId })))
      return sendDenied(options.audit, request, reply, {
        status: 404,
        action: RECORD_PERMISSION[type],
      });
  }
  const input = { access, userId, slot, plugins, ...(recordId ? { recordId } : {}) };
  return { frames: await framesFor(options.keys, input) };
}

export function uiRoutes(options: UiOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const view = { tags, response: { 200: schema.uiView } };
    app.get('/plugins/ui', { config, schema: view }, (request) =>
      uiView(options, accessOf(request)),
    );
    const slots = { tags, querystring: schema.slotQuery, response: { 200: schema.slotFrames } };
    app.get('/plugins/ui/slots', { config, schema: slots }, (request, reply) =>
      slotFrames(options, request, reply, request.query),
    );
    const keys = { tags, response: { 200: schema.jwks } };
    app.get('/plugins/context-keys', { config, schema: keys }, (request) =>
      options.keys.jwks(accessOf(request).tenantId),
    );
  };
}
