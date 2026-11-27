// CrmRepository (ADR-001 §2) backed by Corteza namespace `lavin_crm`. Every call is checked with
// Lavin's grants (`crm.<entity>.view|create|edit`); an out-of-scope record is reported as absent
// (null), the same as a missing one (backend rules: 404, no leak).
import type { Access } from '@lavin/authz';
import { CortezaError, type CortezaClient, type CortezaModule } from './corteza.ts';
import { CrmConflictError, localLock, type Locker } from './lock.ts';
import { fromCorteza, toCorteza } from './mapping.ts';
import { inScope, scopeQuery } from './scope.ts';

export type CrmEntity = 'lead' | 'account' | 'contact' | 'deal';
export interface Ownership {
  teamId: string;
  ownerUserId: string;
}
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

async function search(ctx: Context, access: Access, entity: CrmEntity, input: SearchInput) {
  const permission = `crm.${entity}.view`;
  const scope = scopeQuery(access, permission);
  if (!scope) return [];
  const { ns, module } = await ctx.meta(entity);
  const text = (input.text ?? '').replace(SAFE_TEXT, '').trim();
  const field = input.field ?? 'title';
  if (text && !module.fields.some((item) => item.name === field))
    throw new Error('unknown search field');
  const query = text ? `${scope} AND ${field} LIKE '%${text}%'` : scope;
  const params = { query, limit: String(input.limit ?? 20), sort: 'createdAt DESC' };
  const page = await ctx.client.search(ns, module.moduleID, params);
  return page.set
    .map((record) => fromCorteza(module, record))
    .filter((record) => inScope(access, permission, record));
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
    ownerUserId,
    fields: input.fields,
    createdAt: '',
    updatedAt: null,
    deletedAt: null,
  };
  if (!inScope(access, `crm.${entity}.create`, draft)) return null;
  const values = [
    ...toCorteza(module, input.fields),
    { name: 'tenant_id', value: access.tenantId },
    { name: 'team_id', value: teamId },
    { name: 'owner_user_id', value: ownerUserId },
  ];
  return fromCorteza(module, await ctx.client.createRecord(ns, module.moduleID, values));
}

const STALE = /modified by someone else/i;

/**
 * Partial update with optimistic concurrency: `revision` must be the record's current one, else
 * CrmConflictError (412). Corteza replaces the whole value set, so unchanged values are resent.
 */
async function update(
  ctx: Context,
  access: Access,
  entity: CrmEntity,
  input: { id: string; fields: Record<string, unknown>; revision: number },
) {
  return ctx.lock(`crm:${entity}:${input.id}`, async () => {
    const found = await readRaw(ctx, entity, input.id);
    if (!found) return null;
    const { ns, module, raw } = found;
    const current = fromCorteza(module, raw);
    if (!inScope(access, `crm.${entity}.edit`, current) || current.deletedAt) return null;
    if (current.revision !== input.revision) throw new CrmConflictError();
    const values = [
      ...toCorteza(module, { ...current.fields, ...input.fields }),
      { name: 'tenant_id', value: current.tenantId },
      ...(current.teamId ? [{ name: 'team_id', value: current.teamId }] : []),
      ...(current.ownerUserId ? [{ name: 'owner_user_id', value: current.ownerUserId }] : []),
    ];
    const write = { values, ownedBy: raw.ownedBy, updatedAt: raw.updatedAt };
    const saved = await ctx.client
      .updateRecord(ns, module.moduleID, input.id, write)
      .catch((error: unknown) => {
        throw error instanceof CortezaError && STALE.test(error.message)
          ? new CrmConflictError()
          : error;
      });
    return fromCorteza(module, saved);
  });
}

export type CrmRepository = ReturnType<typeof cortezaCrm>;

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
    search: (access: Access, entity: CrmEntity, input: SearchInput) =>
      search(ctx, access, entity, input),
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
      change: { fields: Record<string, unknown>; revision: number },
    ) => update(ctx, access, entity, { id, ...change }),
  };
}
