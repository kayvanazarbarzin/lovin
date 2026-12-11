// /customer-groups (T-537): customer groups are tenant-wide definitions, read with `crm.group.view`
// and made, edited and deleted with `crm.group.manage`; every save is a new version that the
// worker applies to the accounts (`membership_current` until then is false). Accounts are only
// ever shown inside the caller's `crm.account.view` scope. Saves are audited.
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit } from '../audit/index.ts';
import { memberCounts, previewAccounts } from './group-accounts.ts';
import { groupRule } from './group-rules.ts';
import { groupCreate, groupOut, groupPatch, previewOut, toGroup } from './group-schema.ts';
import {
  GROUP_FIELDS,
  groupChanged,
  liveGroup,
  lockGroups,
  type Actor,
  type GroupRow,
} from './group-store.ts';
import type { CrmOptions } from './options.ts';
import { idParams, ifMatch } from './schema.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const tags = ['crm'];
const view = { permission: 'crm.group.view' as const };
const manage = { permission: 'crm.group.manage' as const };
const versionOf = (header: string) => Number(header.replace(/\D/gu, ''));

function actorOf(access: Access, correlationId: string): Actor {
  return { type: 'user', id: access.userId ?? '', correlationId };
}

interface AuditFact {
  access: Access;
  action: string;
  id: string;
  changes: Record<string, unknown>;
  correlationId: string;
}

async function audited(tx: ClientBase, entry: AuditFact) {
  await writeAudit(tx, {
    tenant_id: entry.access.tenantId,
    actor_type: 'user',
    actor_id: entry.access.userId ?? '',
    action: entry.action,
    entity_type: 'customer_group',
    entity_id: entry.id,
    changes: entry.changes,
    outcome: 'success',
    correlation_id: entry.correlationId,
  });
}

function reads(app: App, options: CrmOptions) {
  app.get(
    '/customer-groups',
    { config: view, schema: { tags, response: { 200: z.object({ items: z.array(groupOut) }) } } },
    async (request) => {
      const access = request.access as Access;
      const { rows } = await options.pool.query<GroupRow>(
        `SELECT ${GROUP_FIELDS} FROM sale.customer_group
          WHERE tenant_id = $1 AND deleted_at IS NULL ORDER BY name, key`,
        [access.tenantId],
      );
      const counts = await memberCounts(options.pool, access);
      return { items: rows.map((row) => toGroup(row, counts.get(row.id) ?? 0)) };
    },
  );
  app.get(
    '/customer-groups/:id',
    { config: view, schema: { tags, params: idParams, response: { 200: groupOut } } },
    async (request, reply) => {
      const access = request.access as Access;
      const group = await transaction(options.pool, (tx) =>
        liveGroup(tx, access.tenantId, request.params.id),
      );
      if (!group) return sendProblem(request, reply, { status: 404, code: 'NOT_FOUND' });
      return reply.header('etag', `"${group.version}"`).send(toGroup(group));
    },
  );
  app.post(
    '/customer-groups/preview',
    {
      config: manage,
      schema: { tags, body: z.strictObject({ rule: groupRule }), response: { 200: previewOut } },
    },
    async (request) => previewAccounts(options.pool, request.access as Access, request.body.rule),
  );
}

function create(app: App, options: CrmOptions) {
  app.post(
    '/customer-groups',
    { config: manage, schema: { tags, body: groupCreate, response: { 201: groupOut } } },
    async (request, reply) => {
      const access = request.access as Access;
      const { key, name, kind, rule = { any: [] } } = request.body;
      const group = await transaction(options.pool, async (tx) => {
        const { rows } = await tx.query<GroupRow>(
          `INSERT INTO sale.customer_group (tenant_id, key, name, kind, rule, created_by)
           VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING ${GROUP_FIELDS}`,
          [access.tenantId, key, name, kind, JSON.stringify(rule), access.userId ?? null],
        );
        const made = rows[0];
        if (!made) return null;
        await groupChanged(tx, made, { kind: 'created', actor: actorOf(access, request.id) });
        const changes = { key, kind, version: 1 };
        await audited(tx, {
          access,
          action: 'crm.group.create',
          id: made.id,
          changes,
          correlationId: request.id,
        });
        return made;
      });
      if (!group) return sendProblem(request, reply, { status: 409, code: 'GROUP_KEY_TAKEN' });
      return reply.code(201).header('etag', '"1"').send(toGroup(group));
    },
  );
}

interface Edit {
  id: string;
  version: number;
  patch: z.infer<typeof groupPatch>;
  correlationId: string;
}

/** A new version of the group, or the status that refuses it. */
async function saveEdit(tx: ClientBase, access: Access, edit: Edit) {
  const { name, rule } = edit.patch;
  const group = await liveGroup(tx, access.tenantId, edit.id, true);
  if (!group) return 404 as const;
  if (group.version !== edit.version) return 412 as const;
  if (rule && (group.kind === 'manual') !== !rule.any.length) return 422 as const;
  const { rows } = await tx.query<GroupRow>(
    `UPDATE sale.customer_group SET name = coalesce($2, name), rule = coalesce($3, rule),
            version = version + 1, updated_at = now() WHERE id = $1 RETURNING ${GROUP_FIELDS}`,
    [group.id, name ?? null, rule ? JSON.stringify(rule) : null],
  );
  const saved = rows[0] as GroupRow;
  await groupChanged(tx, saved, { kind: 'updated', actor: actorOf(access, edit.correlationId) });
  await audited(tx, {
    access,
    action: 'crm.group.edit',
    id: saved.id,
    changes: { fields: Object.keys(edit.patch), version: saved.version },
    correlationId: edit.correlationId,
  });
  return saved;
}

function edit(app: App, options: CrmOptions) {
  app.patch(
    '/customer-groups/:id',
    {
      config: manage,
      schema: {
        tags,
        params: idParams,
        headers: ifMatch,
        body: groupPatch,
        response: { 200: groupOut },
      },
    },
    async (request, reply) => {
      const access = request.access as Access;
      const result = await transaction(options.pool, (tx) =>
        saveEdit(tx, access, {
          id: request.params.id,
          version: versionOf(request.headers['if-match']),
          patch: request.body,
          correlationId: request.id,
        }),
      );
      if (result === 404) return sendProblem(request, reply, { status: 404, code: 'NOT_FOUND' });
      if (result === 412)
        return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
      if (result === 422)
        return sendProblem(request, reply, { status: 422, code: 'GROUP_RULE_KIND' });
      return reply.header('etag', `"${result.version}"`).send(toGroup(result));
    },
  );
}

function remove(app: App, options: CrmOptions) {
  app.delete(
    '/customer-groups/:id',
    {
      config: manage,
      schema: { tags, params: idParams, headers: ifMatch, response: { 204: z.null() } },
    },
    async (request, reply) => {
      const access = request.access as Access;
      const result = await transaction(options.pool, async (tx) => {
        await lockGroups(tx, access.tenantId);
        const group = await liveGroup(tx, access.tenantId, request.params.id, true);
        if (!group) return 404;
        if (group.version !== versionOf(request.headers['if-match'])) return 412;
        await tx.query('UPDATE sale.customer_group SET deleted_at = now() WHERE id = $1', [
          group.id,
        ]);
        await tx.query('DELETE FROM sale.customer_group_member WHERE group_id = $1', [group.id]);
        await groupChanged(tx, group, { kind: 'deleted', actor: actorOf(access, request.id) });
        const changes = { key: group.key, version: group.version };
        await audited(tx, {
          access,
          action: 'crm.group.delete',
          id: group.id,
          changes,
          correlationId: request.id,
        });
        return 204;
      });
      if (result === 404) return sendProblem(request, reply, { status: 404, code: 'NOT_FOUND' });
      if (result === 412)
        return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
      return reply.code(204).send(null);
    },
  );
}

export function groupRoutes(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    reads(app, options);
    create(app, options);
    edit(app, options);
    remove(app, options);
  };
}
