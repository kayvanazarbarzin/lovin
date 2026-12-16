// PATCH /deals/{id} (T-541, owner-approved): title, amount, the linked contact / account and
// (T-504) the expected close date and forecast category of a deal, with If-Match (stale = 412)
// inside the `crm.deal.edit` scope (else 404 + audit). The stage never changes here: only
// POST /deals/{id}/transitions moves a deal. A linked contact or account must be one the editor
// can see (else 422, without telling whether it exists). The Corteza projector publishes the
// change; the audit row names the changed fields only. While the deal has product lines (T-554)
// its amount follows them, and an amount in the patch is refused (409 AMOUNT_FROM_LINES).
import type { Access } from '@lavin/authz';
import { CrmConflictError, recordIdOf, type CrmEntity } from '@lavin/crm-adapter';
import { normalizePersian } from '@lavin/i18n';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit } from '../audit/index.ts';
import { deal, FORECAST_CATEGORIES, toDeal } from './deals.ts';
import type { CrmOptions } from './options.ts';
import { idParams, ifMatch } from './schema.ts';

export const dealPatch = z
  .strictObject({
    title: z.string().trim().min(1).max(200).optional(),
    amount: z.number().nonnegative().max(1e15).nullable().optional(),
    contact_id: z.guid().nullable().optional(),
    account_id: z.guid().nullable().optional(),
    expected_close: z.iso.date().nullable().optional(),
    forecast_category: z.enum(FORECAST_CATEGORIES).nullable().optional(),
  })
  .refine((input) => Object.keys(input).length > 0, { message: 'empty patch' });
type DealPatch = z.infer<typeof dealPatch>;

const LINKS = { contact_id: 'contact', account_id: 'account' } as const;

/** The first linked record the editor cannot see, as its problem code. */
async function unknownLink(options: CrmOptions, access: Access, input: DealPatch) {
  for (const [field, entity] of Object.entries(LINKS) as [keyof typeof LINKS, CrmEntity][]) {
    const id = input[field];
    if (!id) continue;
    const recordId = recordIdOf(access.tenantId, entity, id);
    const found = recordId ? await options.crm.get(access, entity, recordId) : null;
    if (!found) return entity === 'contact' ? 'UNKNOWN_CONTACT' : 'UNKNOWN_ACCOUNT';
  }
  return null;
}

function fieldsOf(input: DealPatch): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (input.title !== undefined) fields['title'] = normalizePersian(input.title);
  const plain = ['amount', 'contact_id', 'account_id', 'expected_close', 'forecast_category'];
  for (const name of plain as (keyof DealPatch)[])
    if (input[name] !== undefined) fields[name] = input[name];
  return fields;
}

/** T-554: 'locked' while the patch sets an amount the deal's product lines own; 'absent' if unseen. */
async function amountRefusal(
  options: CrmOptions,
  access: Access,
  input: { id: string; recordId: string; patch: DealPatch },
) {
  if (input.patch.amount === undefined || !options.amountLocked) return null;
  if (!(await options.amountLocked(access.tenantId, input.id.toLowerCase()))) return null;
  return (await options.crm.get(access, 'deal', input.recordId)) ? 'locked' : 'absent';
}

const staleAsMarker = (error: unknown) => {
  if (error instanceof CrmConflictError) return 'stale' as const;
  throw error;
};

function auditEdit(
  options: CrmOptions,
  access: Access,
  edit: { id: string; fields: string[]; version: number; correlationId: string },
) {
  return writeAudit(options.pool, {
    tenant_id: access.tenantId,
    actor_type: 'user',
    actor_id: access.userId ?? '',
    action: 'crm.deal.edit',
    entity_type: 'deal',
    entity_id: edit.id,
    changes: { fields: edit.fields, version: edit.version },
    outcome: 'success',
    correlation_id: edit.correlationId,
  });
}

const EDIT_CONFIG = { permission: 'crm.deal.edit' as const };
const EDIT_SCHEMA = {
  tags: ['crm'],
  params: idParams,
  headers: ifMatch,
  body: dealPatch,
  response: { 200: deal },
};

export function dealEditRoute(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    app.patch(
      '/deals/:id',
      { config: EDIT_CONFIG, schema: EDIT_SCHEMA },
      async (request, reply) => {
        const access = request.access as Access;
        const absent = () =>
          sendDenied(options.audit, request, reply, { status: 404, action: 'crm.deal.edit' });
        const recordId = recordIdOf(access.tenantId, 'deal', request.params.id);
        if (!recordId) return absent();
        const refusal = await amountRefusal(options, access, {
          id: request.params.id,
          recordId,
          patch: request.body,
        });
        if (refusal === 'absent') return absent();
        if (refusal) return sendProblem(request, reply, { status: 409, code: 'AMOUNT_FROM_LINES' });
        const problem = await unknownLink(options, access, request.body);
        if (problem) return sendProblem(request, reply, { status: 422, code: problem });
        const revision = Number(request.headers['if-match'].replace(/\D/g, ''));
        const record = await options.crm
          .update(access, 'deal', recordId, { fields: fieldsOf(request.body), revision })
          .catch(staleAsMarker);
        if (record === 'stale')
          return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
        if (!record) return absent();
        await auditEdit(options, access, {
          id: request.params.id,
          fields: Object.keys(request.body),
          version: record.revision,
          correlationId: request.id,
        });
        return reply.header('etag', `"${record.revision}"`).send(toDeal(access, record));
      },
    );
  };
}
