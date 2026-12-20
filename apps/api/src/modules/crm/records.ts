// Accounts and contacts on Corteza (SALE-003, T-107): the rules of /leads (scope in Corteza, out of
// scope = 404 + audit, If-Match/412, field policy per entity) with a plain field set; `name` is the
// Corteza `title`. Input is normalized at this boundary. A PATCH clears a field with `null` (T-581,
// merge-patch), except the name and an account's country, which every record keeps.
import { applyFieldPolicy, type Access } from '@lavin/authz';
import {
  CrmConflictError,
  recordAggregateId,
  recordIdOf,
  type CrmRecord,
} from '@lavin/crm-adapter';
import { createEvent, writeOutbox } from '@lavin/events';
import { normalizeIranPhone, normalizePersian, normalizePostalCode } from '@lavin/i18n';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { transaction } from '../../db.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit } from '../audit/index.ts';
import { ACCOUNT_FIELD_SCHEMAS, ACCOUNT_FIELDS } from './accounts.ts';
import { businessUnitOf } from './intake.ts';
import type { CrmOptions } from './options.ts';

export interface RecordKind {
  entity: 'contact' | 'account';
  path: '/contacts' | '/accounts';
  fields: readonly string[];
}
export const CONTACTS: RecordKind = {
  entity: 'contact',
  path: '/contacts',
  fields: ['name', 'phone', 'email', 'account_id'],
};
export const ACCOUNTS: RecordKind = {
  entity: 'account',
  path: '/accounts',
  fields: ACCOUNT_FIELDS,
};

const text = z.string().trim().min(1).max(200);
const FIELD_SCHEMAS: Record<string, z.ZodType<string>> = {
  ...ACCOUNT_FIELD_SCHEMAS,
  account_id: z.guid(),
  email: z.email().max(200),
};
const inputFields = (kind: RecordKind) =>
  Object.fromEntries(kind.fields.map((field) => [field, FIELD_SCHEMAS[field] ?? text]));
const KEPT = new Set(['name', 'country']);
const patchFields = (kind: RecordKind) =>
  Object.fromEntries(
    Object.entries(inputFields(kind)).map(([field, schema]) => [
      field,
      KEPT.has(field) ? schema : schema.nullable(),
    ]),
  );

export const recordSchemas = (kind: RecordKind) => ({
  out: z.object({
    id: z.guid(),
    crm_ref: z.string(),
    ...Object.fromEntries(kind.fields.map((field) => [field, z.string().optional()])),
    team_id: z.guid().nullable(),
    owner_id: z.guid().nullable(),
    version: z.int(),
    created_at: z.string(),
  }),
  create: z.strictObject(inputFields(kind)).partial().required({ name: true }),
  patch: z
    .strictObject(patchFields(kind))
    .partial()
    .refine((input) => Object.keys(input).length > 0, { message: 'empty patch' }),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RecordOutput extends Record<string, unknown> {
  id: string;
  crm_ref: string;
  team_id: string | null;
  owner_id: string | null;
  version: number;
  created_at: string;
}

export function toRecord(kind: RecordKind, access: Access, record: CrmRecord): RecordOutput {
  const out: RecordOutput = {
    id: recordAggregateId(access.tenantId, kind.entity, record.id),
    crm_ref: record.id,
    team_id: record.teamId && UUID.test(record.teamId) ? record.teamId : null,
    owner_id: record.ownerUserId && UUID.test(record.ownerUserId) ? record.ownerUserId : null,
    version: record.revision,
    created_at: record.createdAt,
  };
  for (const field of kind.fields) {
    const value = record.fields[field === 'name' ? 'title' : field];
    if (typeof value === 'string' && value) out[field] = value;
  }
  return applyFieldPolicy(access, `crm.${kind.entity}`, out) as RecordOutput;
}

const NORMALIZE: Record<string, (value: string) => string> = {
  name: normalizePersian,
  phone: normalizeIranPhone,
  email: (value) => value.toLowerCase(),
  country: (value) => value.toUpperCase(),
  province: normalizePersian,
  city: normalizePersian,
  postal_code: normalizePostalCode,
  address_line: normalizePersian,
};

/** API fields → Corteza fields, normalized (`name` is Corteza's `title`); `null` clears a field. */
export function toFields(input: Record<string, unknown>) {
  const fields: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(input)) {
    const raw = typeof value === 'string' ? value : null;
    const normalize = NORMALIZE[field];
    fields[field === 'name' ? 'title' : field] = raw && normalize ? normalize(raw) : raw;
  }
  return fields;
}

export interface Exchange {
  request: FastifyRequest;
  reply: FastifyReply;
}

export const absent = (options: CrmOptions, exchange: Exchange, action: string) =>
  sendDenied(options.audit, exchange.request, exchange.reply, { status: 404, action });

export async function auditWrite(
  options: CrmOptions,
  exchange: Exchange,
  entry: { action: string; id: string; fields: string[] },
) {
  const access = exchange.request.access as Access;
  await writeAudit(options.pool, {
    tenant_id: access.tenantId,
    actor_type: access.userId ? 'user' : 'service',
    actor_id: access.userId ?? exchange.request.principal?.subject ?? '',
    action: entry.action,
    entity_type: entry.action.split('.')[1] ?? 'record',
    entity_id: entry.id,
    changes: { fields: entry.fields },
    outcome: 'success',
    correlation_id: exchange.request.id,
  });
}

async function recordCreated(
  options: CrmOptions,
  exchange: Exchange & { kind: RecordKind; input: Record<string, unknown> },
  record: CrmRecord,
  id: string,
) {
  const access = exchange.request.access as Access;
  const actorId = access.userId ?? exchange.request.principal?.subject ?? '';
  const actorType = access.userId ? 'user' : 'service';
  await transaction(options.pool, async (tx) => {
    await writeAudit(tx, {
      tenant_id: access.tenantId,
      actor_type: actorType,
      actor_id: actorId,
      action: `crm.${exchange.kind.entity}.create`,
      entity_type: exchange.kind.entity,
      entity_id: id,
      changes: { fields: Object.keys(exchange.input) },
      outcome: 'success',
      correlation_id: exchange.request.id,
    });
    await writeOutbox(
      tx,
      createEvent({
        tenant_id: access.tenantId,
        event_type: `${exchange.kind.entity}.created.v1`,
        schema_version: 1,
        aggregate_type: exchange.kind.entity,
        aggregate_id: id,
        aggregate_version: record.revision,
        correlation_id: exchange.request.id,
        actor: { type: actorType, id: actorId },
        payload: { team_id: record.teamId, owner_id: record.ownerUserId },
      }),
    );
  });
}

export async function createRecord(
  options: CrmOptions,
  exchange: Exchange & { kind: RecordKind; input: Record<string, unknown> },
) {
  const access = exchange.request.access as Access;
  const actorId = access.userId ?? exchange.request.principal?.subject ?? '';
  const teamId = access.teamIds[0] ?? null;
  const businessUnitId = await businessUnitOf(options.pool, access, teamId);
  const owner = { teamId, ownerUserId: actorId, businessUnitId };
  const record = await options.crm.create(
    access,
    exchange.kind.entity,
    toFields(exchange.input),
    owner,
  );
  const action = `crm.${exchange.kind.entity}.create`;
  if (!record)
    return sendDenied(options.audit, exchange.request, exchange.reply, { status: 403, action });
  const id = recordAggregateId(access.tenantId, exchange.kind.entity, record.id);
  await recordCreated(options, exchange, record, id);
  return exchange.reply
    .code(201)
    .header('etag', `"${record.revision}"`)
    .send(toRecord(exchange.kind, access, record));
}

/** PATCH with If-Match: 200 + ETag, 412 when stale, 404 + audit when absent or out of scope. */
export async function patchRecord(
  options: CrmOptions,
  exchange: Exchange & {
    kind: RecordKind;
    id: string;
    ifMatch: string;
    input: Record<string, unknown>;
  },
) {
  const access = exchange.request.access as Access;
  const { kind } = exchange;
  const action = `crm.${kind.entity}.edit`;
  const recordId = recordIdOf(access.tenantId, kind.entity, exchange.id);
  if (!recordId) return absent(options, exchange, action);
  const change = {
    fields: toFields(exchange.input),
    revision: Number(exchange.ifMatch.replace(/\D/g, '')),
  };
  const record = await options.crm
    .update(access, kind.entity, recordId, change)
    .catch((error: unknown) => {
      if (error instanceof CrmConflictError) return 'stale' as const;
      throw error;
    });
  if (record === 'stale')
    return sendProblem(exchange.request, exchange.reply, { status: 412, code: 'VERSION_CONFLICT' });
  if (!record) return absent(options, exchange, action);
  await auditWrite(options, exchange, {
    action,
    id: exchange.id,
    fields: Object.keys(exchange.input),
  });
  return exchange.reply.header('etag', `"${record.revision}"`).send(toRecord(kind, access, record));
}
