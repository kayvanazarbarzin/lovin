// CrmRepository (ADR-001 §2) backed by Corteza namespace `lavin_crm`. Every call is checked with
// Lavin's grants (`crm.<entity>.view|create|edit`); an out-of-scope record is reported as absent
// (null), the same as a missing one (backend rules: 404, no leak).
import type { Access } from '@lavin/authz';
import { CortezaError, type CortezaClient, type CortezaModule } from './corteza.ts';
import { CrmConflictError, localLock, type Locker } from './lock.ts';
import { fromCorteza, toCorteza } from './mapping.ts';
import { inScope, scopeQuery } from './scope.ts';

export type CrmEntity = 'lead' | 'account' | 'contact' | 'deal' | 'quote' | 'contract';
export interface Ownership {
  teamId: string | null;
  ownerUserId: string;
  businessUnitId?: string | null;
}

const ownershipValues = (record: {
  tenantId: string;
  teamId: string | null;
  businessUnitId: string | null;
  ownerUserId: string | null;
}) => [
  { name: 'tenant_id', value: record.tenantId },
  ...(record.teamId ? [{ name: 'team_id', value: record.teamId }] : []),
  ...(record.businessUnitId ? [{ name: 'bu_id', value: record.businessUnitId }] : []),
  ...(record.ownerUserId ? [{ name: 'owner_user_id', value: record.ownerUserId }] : []),
];
export interface SearchInput {
  text?: string;
  field?: string;
  limit?: number;
}

interface Context {
  client: CortezaClient;
  meta: (entity: CrmEntity) => Promise<{ ns: string; module: CortezaModule }>;
  lock: Locker;
}

const SAFE_TEXT = /[^\p{L}\p{N}\s@.+-]/gu;
const ZWNJ = /\u200c+/gu;

/**
 * Search text safe inside a quoted LIKE: letters, digits, spaces and `@.+-` only. A ZWNJ becomes a
 * wildcard (T-578), so «نیک‌نام» finds a name stored with or without its ZWNJ.
 */
export function searchText(text: string): string {
  const kept = text.replace(SAFE_TEXT, (char) => (char === '\u200c' ? char : ''));
  return kept.replace(ZWNJ, '%').trim();
}

/** Module definitions are cached briefly; an admin's new field shows up after `moduleTtlMs`. */
function moduleCache(client: CortezaClient, slug: string, ttlMs: number) {
  let cache: { at: number; ns: string; modules: Map<string, CortezaModule> } | undefined;
  return {
    refresh: () => {
      cache = undefined;
    },
    async meta(entity: CrmEntity) {
      if (!cache || Date.now() - cache.at > ttlMs) {
        const namespace = (await client.namespaces(slug)).set[0];
        if (!namespace) throw new Error(`Corteza namespace ${slug} missing`);
        const modules = (await client.modules(namespace.namespaceID)).set;
        cache = {
          at: Date.now(),
          ns: namespace.namespaceID,
          modules: new Map(modules.map((m) => [m.handle, m])),
        };
      }
      const module = cache.modules.get(entity);
      if (!module) throw new Error(`Corteza module ${entity} missing`);
      return { ns: cache.ns, module };
    },
  };
}

const missing = (error: unknown) =>
  error instanceof CortezaError &&
  (error.status === 404 || /not exist|not found/i.test(error.message));

async function readRaw(ctx: Context, entity: CrmEntity, id: string) {
  const { ns, module } = await ctx.meta(entity);
  try {
    return { ns, module, raw: await ctx.client.getRecord(ns, module.moduleID, id) };
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}

async function read(
  ctx: Context,
  access: Access,
  target: { entity: CrmEntity; id: string; action: 'view' | 'edit' },
) {
  const found = await readRaw(ctx, target.entity, target.id);
  if (!found) return null;
  const record = fromCorteza(found.module, found.raw);
  const permission = `crm.${target.entity}.${target.action}`;
  return inScope(access, permission, record) && !record.deletedAt ? record : null;
}

export interface ListInput extends SearchInput {
  /** Exact matches on business or ownership fields; values are enum codes or UUIDs. */
  filters?: Record<string, string>;
  /** Corteza sort, e.g. `createdAt DESC`. */
  sort?: string;
  cursor?: string;
}

const SAFE_VALUE = /^[\w.@+-]{1,100}$/;
const SORT = /^(createdAt|updatedAt|[a-z_]+) (ASC|DESC)$/;

function listQuery(module: CortezaModule, scope: string, input: ListInput) {
  const parts = [scope];
  for (const [name, value] of Object.entries(input.filters ?? {})) {
    const known = module.fields.some((field) => field.name === name) || name === 'owner_user_id';
    if (!known || !SAFE_VALUE.test(value)) throw new Error(`invalid filter: ${name}`);
    parts.push(`${name} = '${value}'`);
  }
  const text = searchText(input.text ?? '');
  const field = input.field ?? 'title';
  if (text && !module.fields.some((item) => item.name === field))
    throw new Error('unknown search field');
  if (text) parts.push(`${field} LIKE '%${text}%'`);
  return parts.join(' AND ');
}

/** One page of records in the caller's scope; `nextCursor` is Corteza's opaque page cursor. */
async function list(ctx: Context, access: Access, entity: CrmEntity, input: ListInput) {
  const permission = `crm.${entity}.view`;
  const scope = scopeQuery(access, permission);
  if (!scope) return { items: [], nextCursor: null };
  const { ns, module } = await ctx.meta(entity);
  const sort = input.sort ?? 'createdAt DESC';
  if (!SORT.test(sort)) throw new Error('invalid sort');
  const params: Record<string, string> = {
    query: listQuery(module, scope, input),
    limit: String(input.limit ?? 20),
    sort,
    ...(input.cursor ? { pageCursor: input.cursor } : {}),
  };
  const page = await ctx.client.search(ns, module.moduleID, params);
  const items = page.set
    .map((record) => fromCorteza(module, record))
    .filter((record) => inScope(access, permission, record));
  return { items, nextCursor: page.filter.nextPage ?? null };
}

async function create(
  ctx: Context,
  access: Access,
  entity: CrmEntity,
  input: { fields: Record<string, unknown>; owner: Ownership },
) {
  const { ns, module } = await ctx.meta(entity);
  const { teamId, ownerUserId } = input.owner;
  const draft = {
    id: '',
    revision: 0,
    tenantId: access.tenantId,
    teamId,
    businessUnitId: input.owner.businessUnitId ?? null,
    ownerUserId,
    fields: input.fields,
    createdAt: '',
    updatedAt: null,
    deletedAt: null,
  };
  if (!inScope(access, `crm.${entity}.create`, draft)) return null;
  const values = [...toCorteza(module, input.fields), ...ownershipValues(draft)];
  return fromCorteza(module, await ctx.client.createRecord(ns, module.moduleID, values));
}

const STALE = /modified by someone else/i;

type RecordTarget = { entity: CrmEntity; id: string };
type Change = { fields: Record<string, unknown>; ownerUserId?: string; businessUnitId?: string };

async function changeRecord(
  ctx: Context,
  { entity, id }: RecordTarget,
  change: (record: ReturnType<typeof fromCorteza>) => Change | null,
) {
  return ctx.lock(`crm:${entity}:${id}`, async () => {
    const found = await readRaw(ctx, entity, id);
    if (!found) return null;
    const { ns, module, raw } = found;
    const current = fromCorteza(module, raw);
    if (current.deletedAt) return null;
    const next = change(current);
    if (!next) return null;
    const values = [
      ...toCorteza(module, { ...current.fields, ...next.fields }),
      ...ownershipValues({
        ...current,
        ownerUserId: next.ownerUserId ?? current.ownerUserId,
        businessUnitId: next.businessUnitId ?? current.businessUnitId,
      }),
    ];
    const write = { values, ownedBy: raw.ownedBy, updatedAt: raw.updatedAt };
    const saved = await ctx.client
      .updateRecord(ns, module.moduleID, id, write)
      .catch((error: unknown) => {
        throw error instanceof CortezaError && STALE.test(error.message)
          ? new CrmConflictError()
          : error;
      });
    return fromCorteza(module, saved);
  });
}

/**
 * Partial update with optimistic concurrency: `revision` must be the record's current one, else
 * CrmConflictError (412). Corteza replaces the whole value set, so unchanged values are resent.
 */
async function update(
  ctx: Context,
  access: Access,
  entity: CrmEntity,
  input: { id: string; fields: Record<string, unknown>; revision: number; ownerUserId?: string },
) {
  return changeRecord(ctx, { entity, id: input.id }, (current) => {
    if (!inScope(access, `crm.${entity}.edit`, current)) return null;
    if (current.revision !== input.revision) throw new CrmConflictError();
    return input;
  });
}

/**
 * Worker-only derived write (a lead's score, a deal's amount from its lines, T-554). It shares the
 * edit lock so it cannot overwrite a concurrent override; unchanged values are not written.
 */
async function derive(
  ctx: Context,
  tenantId: string,
  target: RecordTarget,
  calculate: (fields: Record<string, unknown>) => Record<string, unknown> | null,
) {
  await changeRecord(ctx, target, (record) => {
    if (record.tenantId !== tenantId) return null;
    const fields = calculate(record.fields);
    const changed = fields && Object.entries(fields).some(([k, v]) => record.fields[k] !== v);
    return changed ? { fields } : null;
  });
}

/**
 * Worker-only (T-566): a live record of `teamId` without a business unit gets the team's unit.
 * A record that has a unit, moved team or was deleted meanwhile is left alone (false).
 */
async function assignUnit(
  ctx: Context,
  target: RecordTarget & { tenantId: string },
  unit: { teamId: string; businessUnitId: string },
) {
  const saved = await changeRecord(ctx, target, (record) =>
    record.tenantId === target.tenantId && record.teamId === unit.teamId && !record.businessUnitId
      ? { fields: {}, businessUnitId: unit.businessUnitId }
      : null,
  );
  return saved !== null;
}

/** Soft delete (Corteza keeps the record; `restore` brings it back). Null = absent or out of scope. */
async function remove(ctx: Context, access: Access, entity: CrmEntity, id: string) {
  return ctx.lock(`crm:${entity}:${id}`, async () => {
    const found = await readRaw(ctx, entity, id);
    if (!found) return null;
    const record = fromCorteza(found.module, found.raw);
    if (!inScope(access, `crm.${entity}.edit`, record) || record.deletedAt) return null;
    await ctx.client.deleteRecord(found.ns, found.module.moduleID, id);
    return record;
  });
}

async function restore(ctx: Context, access: Access, entity: CrmEntity, id: string) {
  return ctx.lock(`crm:${entity}:${id}`, async () => {
    const found = await readRaw(ctx, entity, id);
    if (!found) return null;
    const { ns, module } = found;
    if (!inScope(access, `crm.${entity}.edit`, fromCorteza(module, found.raw))) return null;
    if (found.raw.deletedAt) await ctx.client.undeleteRecord(ns, module.moduleID, id);
    return fromCorteza(module, await ctx.client.getRecord(ns, module.moduleID, id));
  });
}

export type CrmRepository = ReturnType<typeof cortezaCrm>;

type Scorer = (fields: Record<string, unknown>) => unknown;
const scoreChange = (score: unknown) => (score === undefined ? null : { score });

/** `lock` serializes updates per record; use `advisoryLock(pool)` when several replicas run. */
export function cortezaCrm(
  client: CortezaClient,
  options: { namespace: string; moduleTtlMs?: number; lock?: Locker },
) {
  const modules = moduleCache(client, options.namespace, options.moduleTtlMs ?? 30_000);
  const ctx: Context = { client, meta: modules.meta, lock: options.lock ?? localLock() };
  return {
    meta: modules.meta,
    refresh: modules.refresh,
    get: (access: Access, entity: CrmEntity, id: string) =>
      read(ctx, access, { entity, id, action: 'view' }),
    search: async (access: Access, entity: CrmEntity, input: SearchInput) =>
      (await list(ctx, access, entity, input)).items,
    list: (access: Access, entity: CrmEntity, input: ListInput) => list(ctx, access, entity, input),
    remove: (access: Access, entity: CrmEntity, id: string) => remove(ctx, access, entity, id),
    restore: (access: Access, entity: CrmEntity, id: string) => restore(ctx, access, entity, id),
    rescoreLead: (tenantId: string, id: string, score: Scorer) =>
      derive(ctx, tenantId, { entity: 'lead', id }, (fields) => scoreChange(score(fields))),
    setDealAmount: (tenantId: string, id: string, amount: number) =>
      derive(ctx, tenantId, { entity: 'deal', id }, () => ({ amount })),
    assignUnit: (
      target: RecordTarget & { tenantId: string },
      unit: { teamId: string; businessUnitId: string },
    ) => assignUnit(ctx, target, unit),
    create: (
      access: Access,
      entity: CrmEntity,
      fields: Record<string, unknown>,
      owner: Ownership,
    ) => create(ctx, access, entity, { fields, owner }),
    update: (
      access: Access,
      entity: CrmEntity,
      id: string,
      change: { fields: Record<string, unknown>; revision: number; ownerUserId?: string },
    ) => update(ctx, access, entity, { id, ...change }),
  };
}
