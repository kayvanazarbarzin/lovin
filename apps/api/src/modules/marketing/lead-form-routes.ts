// /campaigns/{id}/lead-forms (T-321): listing needs the campaign in view scope, adding or changing
// a form needs it in edit scope (else 404 + audit). PATCH needs `If-Match` (stale = 412).
import { normalizePersian } from '@lavin/i18n';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { findCampaign } from './campaigns.ts';
import {
  createLeadForm,
  FORM_FIELDS,
  listLeadForms,
  updateLeadForm,
  type LeadFormRow,
} from './lead-forms.ts';
import { actorOf, type MarketingOptions } from './options.ts';
import { EDIT, VIEW } from './records.ts';
import { ifMatch, versionOf } from './schemas.ts';

const tags = ['marketing'];
const idParams = z.object({ id: z.guid() });
const itemParams = z.object({ id: z.guid(), formId: z.guid() });
const path = '/campaigns/:id/lead-forms';

const fields = z
  .array(z.strictObject({ name: z.enum(FORM_FIELDS), required: z.boolean().default(false) }))
  .min(1)
  .max(FORM_FIELDS.length)
  .refine((list) => new Set(list.map((field) => field.name)).size === list.length, {
    message: 'each field once',
  });
const title = z.string().trim().min(1).max(200).transform(normalizePersian);
const consentText = z.string().trim().min(1).max(2000).transform(normalizePersian);
const formCreate = z.strictObject({
  title,
  fields,
  consent_text: consentText,
  landing_draft_id: z.guid().nullable().default(null),
});
const formPatch = z
  .strictObject({
    title: title.optional(),
    fields: fields.optional(),
    consent_text: consentText.optional(),
    landing_draft_id: z.guid().nullable().optional(),
    status: z.enum(['active', 'closed']).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'empty patch');
const formView = z.object({
  id: z.guid(),
  campaign_id: z.guid(),
  code: z.string(),
  title: z.string(),
  fields: z.array(z.object({ name: z.string(), required: z.boolean() })),
  consent_text: z.string(),
  landing_draft_id: z.guid().nullable(),
  status: z.string(),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});

const toView = (row: LeadFormRow) => ({
  ...row,
  version: Number(row.version),
  created_at: row.created_at.toISOString(),
  updated_at: row.updated_at.toISOString(),
});

function listRoute(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const response = { 200: z.object({ items: z.array(formView) }) };
    const schema = { tags, params: idParams, response };
    app.get(path, { config: { permission: VIEW }, schema }, async (request, reply) => {
      const actor = actorOf(request);
      const permission = VIEW;
      const campaign =
        actor &&
        (await findCampaign(options.pool, actor.access, { id: request.params.id, permission }));
      if (!campaign)
        return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
      const rows = await listLeadForms(options.pool, campaign.id);
      return reply.send({ items: rows.map(toView) });
    });
  };
}

function createRoute(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags, params: idParams, body: formCreate, response: { 201: formView } };
    app.post(path, { config: { permission: EDIT }, schema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor) return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      const result = await transaction(options.pool, async (tx) => {
        const target = { id: request.params.id, permission: EDIT, lock: true };
        const campaign = await findCampaign(tx, actor.access, target);
        if (!campaign) return { kind: 'missing' } as const;
        return createLeadForm(tx, actor, { campaign, fields: request.body });
      });
      if (result.kind === 'missing')
        return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      if (result.kind === 'invalid')
        return sendProblem(request, reply, { status: 422, code: result.code });
      const view = toView(result.row);
      return reply.code(201).header('etag', `"${view.version}"`).send(view);
    });
  };
}

function patchRoute(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const response = { 200: formView };
    const schema = { tags, params: itemParams, headers: ifMatch, body: formPatch, response };
    app.patch(
      `${path}/:formId`,
      { config: { permission: EDIT }, schema },
      async (request, reply) => {
        const actor = actorOf(request);
        if (!actor) return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
        const { id, formId } = request.params;
        const version = versionOf(request.headers['if-match']);
        const result = await transaction(options.pool, async (tx) => {
          const campaign = await findCampaign(tx, actor.access, {
            id,
            permission: EDIT,
            lock: true,
          });
          if (!campaign) return { kind: 'missing' } as const;
          return updateLeadForm(tx, actor, { campaign, id: formId, version, fields: request.body });
        });
        if (result.kind === 'missing' || result.kind === 'denied')
          return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
        if (result.kind === 'stale')
          return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
        if (result.kind === 'invalid')
          return sendProblem(request, reply, { status: 422, code: result.code });
        const view = toView(result.row);
        return reply.header('etag', `"${view.version}"`).send(view);
      },
    );
  };
}

export function leadFormRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(listRoute(options));
    await app.register(createRoute(options));
    await app.register(patchRoute(options));
  };
}
