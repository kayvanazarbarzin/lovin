// Public marketing routes (T-321), no sign-in, each rate limited per client address. The web app
// serves the printed addresses (`<base>/l/<code>`, `/f/<code>`) and relays to these:
// GET /public/marketing/links/{code} → 302 to the target, one click row (bot flag only); else 404.
// GET /public/marketing/forms/{code} → an active form and the approved landing content around it.
// POST /public/marketing/forms/{code}/submissions → one lead through the CRM intake;
// the answer never echoes personal data. Without a CRM the form shows but submissions get 503.
// A/B experiments (T-510): `?visitor=` on the form and link routes and `visitor` in a submission
// assign, expose and convert; GET /public/marketing/experiments/{id}/variant gives a
// touchpoint-text variant. `?nurture=<enrolment>` on a link records a nurture click (T-514).
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendProblem } from '../../problem.ts';
import { clientRateLimit } from '../../rate-limit.ts';
import { approvedLanding } from '../content/index.ts';
import { submitFormLead, type FormLead } from '../crm/index.ts';
import {
  convert,
  expose,
  formExperiment,
  formVariant,
  linkExperiment,
  publicExperiment,
} from './experiment-traffic.ts';
import { findPublicForm, FORM_FIELDS, type PublicForm } from './lead-forms.ts';
import { recordNurtureClick } from './nurture.ts';
import { pageBase } from './seo.ts';
import { pageFacts } from './seo-page.ts';
import type { MarketingOptions } from './options.ts';
import { utm } from './schemas.ts';
import { followLink, isBot, SHORT_CODE } from './short-links.ts';

const tags = ['marketing'];
const config = { permission: 'public' as const };
const FORM_CODE = /^[0-9A-Za-z]{10}$/u;
const formParams = z.object({ code: z.string().max(64) });
const visitorQuery = z.object({ visitor: z.string().max(128).optional() });

const values = z.strictObject({
  full_name: z.string().trim().min(1).max(200).optional(),
  phone: z.string().trim().min(3).max(32).optional(),
  email: z.email().max(200).optional(),
  company_name: z.string().trim().min(1).max(200).optional(),
});
const submission = z.strictObject({
  values,
  consent: z.boolean(),
  utm: utm.default({}),
  visitor: z.string().max(128).optional(),
});
const submissionHeaders = z.object({ 'idempotency-key': z.string().min(8).max(128).optional() });
const publicForm = z.object({
  title: z.string(),
  fields: z.array(z.object({ name: z.enum(FORM_FIELDS), required: z.boolean() })),
  consent_text: z.string(),
  landing: z
    .object({
      title: z.string(),
      blocks: z.array(z.object({ type: z.string(), dir: z.string(), text: z.string() })),
    })
    .nullable(),
  seo: z.object({
    title: z.string(),
    description: z.string(),
    canonical: z.string(),
    lang: z.string(),
    dir: z.string(),
    hreflang: z.array(z.object({ lang: z.string(), href: z.string() })),
    json_ld: z.record(z.string(), z.unknown()),
  }),
  experiment: z
    .object({
      id: z.guid(),
      variant: z.string(),
      headline: z.string().optional(),
      cta: z.string().optional(),
    })
    .optional(),
});

/** A value for a field the form does not ask for, or a missing required one. */
function valuesRefusal(form: PublicForm, given: z.infer<typeof values>) {
  const asked = new Set(form.fields.map((field) => field.name));
  const names = Object.keys(given) as (keyof typeof given)[];
  if (names.length === 0) return 'FIELD_REQUIRED';
  if (names.some((name) => !asked.has(name))) return 'FIELD_NOT_IN_FORM';
  const missing = form.fields.some((field) => field.required && !given[field.name]);
  return missing ? 'FIELD_REQUIRED' : null;
}

/** The CRM intake input: the lead goes to the campaign's owner and team. */
function leadOf(
  form: PublicForm,
  body: z.infer<typeof submission>,
  request: { id: string; key: string | undefined },
): FormLead {
  return {
    tenantId: form.tenant_id,
    correlationId: request.id,
    form: { id: form.id, campaignId: form.campaign_id, consentText: form.consent_text },
    owner: {
      businessUnitId: form.business_unit_id,
      teamId: form.team_id,
      ownerUserId: form.owner_id,
    },
    values: body.values,
    consent: body.consent,
    utm: body.utm,
    key: request.key,
  };
}

function linkRoute(app: Parameters<FastifyPluginAsyncZod>[0], options: MarketingOptions) {
  const admit = clientRateLimit({ perMinute: 60 });
  const schema = {
    tags,
    security: [],
    params: z.object({ code: z.string().max(64) }),
    querystring: visitorQuery.extend({ nurture: z.guid().optional() }),
    response: { 302: z.null().describe('Redirect to the target (Location)') },
  };
  app.get('/public/marketing/links/:code', { config, schema }, async (request, reply) => {
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    if (!admit(request.ip))
      return sendProblem(request, reply, { status: 429, code: 'RATE_LIMITED' });
    const { code } = request.params;
    const bot = isBot(request.headers['user-agent']);
    const target = SHORT_CODE.test(code) ? await followLink(options.pool, { code, bot }) : null;
    if (!target) return sendProblem(request, reply, { status: 404, code: 'NOT_FOUND' });
    const experiment = await linkExperiment(options.pool, code);
    if (experiment) await convert(options.pool, experiment, request.query.visitor);
    if (request.query.nurture) await recordNurtureClick(options.pool, request.query.nurture);
    return reply.redirect(target, 302);
  });
}

function formRoute(app: Parameters<FastifyPluginAsyncZod>[0], options: MarketingOptions) {
  const admit = clientRateLimit({ perMinute: 60 });
  const schema = {
    tags,
    security: [],
    params: formParams,
    querystring: visitorQuery,
    response: { 200: publicForm },
  };
  app.get('/public/marketing/forms/:code', { config, schema }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (!admit(request.ip))
      return sendProblem(request, reply, { status: 429, code: 'RATE_LIMITED' });
    const { code } = request.params;
    const form = FORM_CODE.test(code) ? await findPublicForm(options.pool, code) : undefined;
    if (!form) return sendProblem(request, reply, { status: 404, code: 'NOT_FOUND' });
    const draftId = form.landing_draft_id;
    const landing = draftId
      ? await approvedLanding(options.pool, { tenantId: form.tenant_id, draftId })
      : null;
    const { title, fields, consent_text } = form;
    const experiment = await formVariant(options.pool, form.id, request.query.visitor);
    const base = await pageBase(options.pool, form.tenant_id, options.webUrl);
    const seo = pageFacts({ code, formTitle: title, landing, base });
    return reply.send({
      title,
      fields,
      consent_text,
      landing,
      seo,
      ...(experiment ? { experiment } : {}),
    });
  });
}

function submitRoute(app: Parameters<FastifyPluginAsyncZod>[0], options: MarketingOptions) {
  const admit = clientRateLimit({ perMinute: 20 });
  const received = z.object({ status: z.literal('received') });
  const schema = {
    tags,
    security: [],
    params: formParams,
    headers: submissionHeaders,
    body: submission,
    response: { 200: received, 201: received },
  };
  app.post(
    '/public/marketing/forms/:code/submissions',
    { config, schema },
    async (request, reply) => {
      if (!admit(request.ip))
        return sendProblem(request, reply, { status: 429, code: 'RATE_LIMITED' });
      const { code } = request.params;
      const form = FORM_CODE.test(code) ? await findPublicForm(options.pool, code) : undefined;
      if (!form) return sendProblem(request, reply, { status: 404, code: 'NOT_FOUND' });
      if (!options.crm)
        return sendProblem(request, reply, { status: 503, code: 'CRM_UNAVAILABLE' });
      const refusal = valuesRefusal(form, request.body.values);
      if (refusal) return sendProblem(request, reply, { status: 422, code: refusal });
      const result = await submitFormLead(
        { pool: options.pool, audit: options.audit, crm: options.crm },
        leadOf(form, request.body, { id: request.id, key: request.headers['idempotency-key'] }),
      );
      if (result.kind === 'conflict')
        return sendProblem(request, reply, { status: 409, code: result.code });
      const experiment = result.kind === 'created' && (await formExperiment(options.pool, form.id));
      if (experiment) await convert(options.pool, experiment, request.body.visitor);
      return reply.code(result.kind === 'created' ? 201 : 200).send({ status: 'received' });
    },
  );
}

function variantRoute(app: Parameters<FastifyPluginAsyncZod>[0], options: MarketingOptions) {
  const admit = clientRateLimit({ perMinute: 60 });
  const variant = z.object({ variant: z.string(), text: z.string() });
  const schema = {
    tags,
    security: [],
    params: z.object({ id: z.string().max(64) }),
    querystring: visitorQuery,
    response: { 200: variant },
  };
  app.get(
    '/public/marketing/experiments/:id/variant',
    { config, schema },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      if (!admit(request.ip))
        return sendProblem(request, reply, { status: 429, code: 'RATE_LIMITED' });
      const { id } = request.params;
      const row = z.guid().safeParse(id).success
        ? await publicExperiment(options.pool, id)
        : undefined;
      if (!row) return sendProblem(request, reply, { status: 404, code: 'NOT_FOUND' });
      const chosen = await expose(options.pool, row, request.query.visitor);
      return reply.send({ variant: chosen.key, text: chosen.text });
    },
  );
}

export function publicMarketingRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    variantRoute(app, options);
    linkRoute(app, options);
    formRoute(app, options);
    submitRoute(app, options);
  };
}
