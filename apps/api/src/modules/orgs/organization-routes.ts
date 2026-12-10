// /admin/organization* (T-348): business units, teams, members and work calendars. Every route
// needs a tenant-wide grant: reading `iam.user.read`; units, teams and calendars
// `admin.settings.change`; members `iam.user.update` (membership widens what scope filters show).
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { AuditStore } from '../audit/index.ts';
import { createCalendar, updateCalendar } from './calendars.ts';
import { refused, sendRefusal, tenantCaller, type OrgPermission, type Refusal } from './record.ts';
import {
  createTeam,
  createUnit,
  removeTeamMember,
  rename,
  setHomeUnit,
  setTeamMember,
} from './structure.ts';
import { organizationView, teamMembers, unitMembers } from './structure-read.ts';
import * as schema from './structure-schema.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
interface Options {
  pool: Pool;
  audit: AuditStore;
}

const READ = 'iam.user.read' as const;
const STRUCTURE = 'admin.settings.change' as const;
const MEMBERS = 'iam.user.update' as const;
const BASE = '/admin/organization';
const tags = ['admin'];
const noContent = { 204: z.null() };
const ifMatch = z.object({ 'if-match': z.string().regex(/^(W\/)?"?\d{1,9}"?$/) });

const isRefusal = (value: unknown): value is Refusal =>
  typeof value === 'object' && value !== null && 'kind' in value;

/** A refusal as a problem; otherwise `status` with the value (null = no content). */
function send(request: FastifyRequest, reply: FastifyReply, value: unknown, status: number) {
  if (isRefusal(value)) return sendRefusal(request, reply, value);
  return reply.code(status).send(value ?? null);
}

function guard(options: Options, permission: OrgPermission) {
  return (request: FastifyRequest, reply: FastifyReply) =>
    tenantCaller(options.audit, request, reply, permission);
}

function readRoutes(app: App, options: Options) {
  const caller = guard(options, READ);
  const config = { permission: READ };
  const view = { tags, response: { 200: schema.organizationView } };
  app.get(BASE, { config, schema: view }, async (request, reply) => {
    const who = await caller(request, reply);
    return who ? organizationView(options.pool, who.tenantId) : reply;
  });
  const units = { tags, params: schema.idParams, response: { 200: schema.unitMembers } };
  app.get(
    `${BASE}/business-units/:id/members`,
    { config, schema: units },
    async (request, reply) => {
      const who = await caller(request, reply);
      if (!who) return reply;
      const members = await unitMembers(options.pool, who.tenantId, request.params.id);
      return members ?? sendRefusal(request, reply, refused(404, 'UNIT_NOT_FOUND'));
    },
  );
  const teams = { tags, params: schema.idParams, response: { 200: schema.teamMembers } };
  app.get(`${BASE}/teams/:id/members`, { config, schema: teams }, async (request, reply) => {
    const who = await caller(request, reply);
    if (!who) return reply;
    const members = await teamMembers(options.pool, who.tenantId, request.params.id);
    return members ?? sendRefusal(request, reply, refused(404, 'TEAM_NOT_FOUND'));
  });
}

function structureRoutes(app: App, options: Options) {
  const caller = guard(options, STRUCTURE);
  const config = { permission: STRUCTURE };
  const create = { 201: schema.created };
  const renamed = { 200: schema.created };
  app.post(
    `${BASE}/business-units`,
    { config, schema: { tags, body: schema.unitInput, response: create } },
    async (request, reply) => {
      const who = await caller(request, reply);
      return who
        ? send(request, reply, await createUnit(options.pool, who, request.body), 201)
        : reply;
    },
  );
  app.post(
    `${BASE}/teams`,
    { config, schema: { tags, body: schema.teamInput, response: create } },
    async (request, reply) => {
      const who = await caller(request, reply);
      return who
        ? send(request, reply, await createTeam(options.pool, who, request.body), 201)
        : reply;
    },
  );
  for (const [path, table] of [
    ['business-units', 'business_unit'],
    ['teams', 'team'],
  ] as const) {
    const patch = { tags, params: schema.idParams, body: schema.renameInput, response: renamed };
    app.patch(`${BASE}/${path}/:id`, { config, schema: patch }, async (request, reply) => {
      const who = await caller(request, reply);
      if (!who) return reply;
      const input = { table, id: request.params.id, name: request.body.name };
      return send(request, reply, await rename(options.pool, who, input), 200);
    });
  }
}

function memberRoutes(app: App, options: Options) {
  const caller = guard(options, MEMBERS);
  const config = { permission: MEMBERS };
  const params = schema.memberParams;
  const teamUrl = `${BASE}/teams/:id/members/:userId`;
  const lead = { tags, params, body: schema.leadInput, response: noContent };
  app.put(teamUrl, { config, schema: lead }, async (request, reply) => {
    const who = await caller(request, reply);
    if (!who) return reply;
    const { id: teamId, userId } = request.params;
    const input = { teamId, userId, isLead: request.body.is_lead };
    return send(request, reply, await setTeamMember(options.pool, who, input), 204);
  });
  app.delete(
    teamUrl,
    { config, schema: { tags, params, response: noContent } },
    async (request, reply) => {
      const who = await caller(request, reply);
      if (!who) return reply;
      const input = { teamId: request.params.id, userId: request.params.userId };
      return send(request, reply, await removeTeamMember(options.pool, who, input), 204);
    },
  );
  const unitUrl = `${BASE}/business-units/:id/members/:userId`;
  for (const [method, member] of [
    ['put', true],
    ['delete', false],
  ] as const) {
    app[method](
      unitUrl,
      { config, schema: { tags, params, response: noContent } },
      async (request, reply) => {
        const who = await caller(request, reply);
        if (!who) return reply;
        const input = { unitId: request.params.id, userId: request.params.userId, member };
        return send(request, reply, await setHomeUnit(options.pool, who, input), 204);
      },
    );
  }
}

function calendarRoutes(app: App, options: Options) {
  const caller = guard(options, STRUCTURE);
  const config = { permission: STRUCTURE };
  const create = { tags, body: schema.calendarInput, response: { 201: schema.calendarSaved } };
  app.post(`${BASE}/calendars`, { config, schema: create }, async (request, reply) => {
    const who = await caller(request, reply);
    return who
      ? send(request, reply, await createCalendar(options.pool, who, request.body), 201)
      : reply;
  });
  const update = {
    tags,
    params: schema.idParams,
    headers: ifMatch,
    body: schema.calendarInput,
    response: { 200: schema.calendarSaved },
  };
  app.put(`${BASE}/calendars/:id`, { config, schema: update }, async (request, reply) => {
    const who = await caller(request, reply);
    if (!who) return reply;
    const version = Number(request.headers['if-match'].replace(/\D/g, ''));
    const input = { id: request.params.id, version, calendar: request.body };
    return send(request, reply, await updateCalendar(options.pool, who, input), 200);
  });
}

export function organizationRoutes(options: Options): FastifyPluginAsyncZod {
  return async (app: App) => {
    readRoutes(app, options);
    structureRoutes(app, options);
    memberRoutes(app, options);
    calendarRoutes(app, options);
  };
}
