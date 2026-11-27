// CrmRepository (ADR-001 §2) backed by Corteza namespace `lavin_crm`. Every call is checked with
// Lavin's grants (`crm.<entity>.view|create|edit`); an out-of-scope record is reported as absent
// (null), the same as a missing one (backend rules: 404, no leak).
import type { Access } from '@lavin/authz';
import { CortezaError, type CortezaClient, type CortezaModule } from './corteza.ts';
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

async function read(
  ctx: Context,
  access: Access,
  target: { entity: CrmEntity; id: string; action: 'view' | 'edit' },
) {
  const { entity, id, action } = target;
  const { ns, module } = await ctx.meta(entity);
  try {
    const record = fromCorteza(module, await ctx.client.getRecord(ns, module.moduleID, id));
    return inScope(access, `crm.${entity}.${action}`, record) && !record.deletedAt ? record : null;
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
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

/** Partial update: Corteza replaces the whole value set, so unchanged values are sent again. */
async function update(
  ctx: Context,
  access: Access,
  entity: CrmEntity,
  input: { id: string; fields: Record<string, unknown> },
) {
  const current = await read(ctx, access, { entity, id: input.id, action: 'edit' });
  if (!current) return null;
  const { ns, module } = await ctx.meta(entity);
  const values = [
    ...toCorteza(module, { ...current.fields, ...input.fields }),
    { name: 'tenant_id', value: current.tenantId },
    ...(current.teamId ? [{ name: 'team_id', value: current.teamId }] : []),
    ...(current.ownerUserId ? [{ name: 'owner_user_id', value: current.ownerUserId }] : []),
  ];
  return fromCorteza(module, await ctx.client.updateRecord(ns, module.moduleID, input.id, values));
}

export type CrmRepository = ReturnType<typeof cortezaCrm>;

export function cortezaCrm(
  client: CortezaClient,
  options: { namespace: string; moduleTtlMs?: number },
) {
  const modules = moduleCache(client, options.namespace, options.moduleTtlMs ?? 30_000);
  const ctx: Context = { client, meta: modules.meta };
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
    update: (access: Access, entity: CrmEntity, id: string, fields: Record<string, unknown>) =>
      update(ctx, access, entity, { id, fields }),
  };
}
