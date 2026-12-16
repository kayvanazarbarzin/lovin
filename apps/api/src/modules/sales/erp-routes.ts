// The ERP connector for the system admin (T-509, SALE-011, behind `feature.sales.erp`, permission
// `admin.integrations.manage`): `GET /sales/erp-connector` (state, definition without secrets,
// live records per entity), `PUT /sales/erp-connector` (switch, interval and definition; secrets
// are write-only and kept when left out; 422 INVALID_DEFINITION) and `POST
// /sales/erp-connector/test` (the first page of each entity, saving nothing; every call audited).
import type { Access } from '@lavin/authz';
import {
  ERP_ENTITIES,
  ERP_SECRETS,
  erpHttpSecretsSchema,
  erpHttpTemplateSchema,
  type Kek,
} from '@lavin/settings';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import {
  ERP_CONFIGURE,
  ERP_FEATURE,
  erpCounts,
  erpDefinitionView,
  erpState,
  saveErpConnector,
  storedErpDefinition,
} from './erp-connector.ts';
import { testErpConnector } from './erp-sync.ts';

export interface ErpRouteOptions {
  pool: Pool;
  audit: AuditStore;
  kek: Kek;
  internalHosts?: readonly string[] | undefined;
}

type App = Parameters<FastifyPluginAsyncZod>[0];

const tags = ['sales'];
const config = { permission: ERP_CONFIGURE, feature: ERP_FEATURE } as const;
const instant = z.iso.datetime().nullable();
const entityCounts = z.object(Object.fromEntries(ERP_ENTITIES.map((entity) => [entity, z.int()])));

const connectorView = z.object({
  connector: z
    .object({
      enabled: z.boolean(),
      interval_minutes: z.int(),
      health: z.enum(['unknown', 'up', 'down']),
      health_detail: z.string().nullable(),
      checked_at: instant,
      synced_at: instant,
      failures: z.int(),
      retry_at: instant,
    })
    .nullable(),
  definition: erpHttpTemplateSchema
    .extend({ secrets_set: z.array(z.enum(ERP_SECRETS)) })
    .nullable(),
  records: entityCounts,
});
const connectorPut = z.strictObject({
  enabled: z.boolean(),
  interval_minutes: z.int().min(5).max(1440).default(15),
  definition: erpHttpTemplateSchema,
  secrets: erpHttpSecretsSchema.default({}),
});
const testView = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), items: z.partialRecord(z.enum(ERP_ENTITIES), z.int()) }),
  z.object({ ok: z.literal(false), detail: z.string() }),
]);

const iso = (value: Date | null) => value?.toISOString() ?? null;

function actorOf(request: FastifyRequest) {
  const access = request.access as Access;
  return access.userId
    ? { tenantId: access.tenantId, userId: access.userId, correlationId: request.id }
    : null;
}

async function viewOf(options: ErpRouteOptions, tenantId: string) {
  const state = await erpState(options.pool, tenantId);
  const definition = await storedErpDefinition(options.pool, options.kek, tenantId);
  return {
    connector: state
      ? {
          ...state,
          checked_at: iso(state.checked_at),
          synced_at: iso(state.synced_at),
          retry_at: iso(state.retry_at),
        }
      : null,
    definition: erpDefinitionView(definition),
    records: await erpCounts(options.pool, tenantId),
  };
}

function getRoute(app: App, options: ErpRouteOptions) {
  const schema = { tags, response: { 200: connectorView } };
  app.get('/sales/erp-connector', { config, schema }, async (request) =>
    viewOf(options, (request.access as Access).tenantId),
  );
}

function putRoute(app: App, options: ErpRouteOptions) {
  const schema = { tags, body: connectorPut, response: { 200: connectorView } };
  app.put('/sales/erp-connector', { config, schema }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor)
      return sendDenied(options.audit, request, reply, { status: 403, action: ERP_CONFIGURE });
    const saved = await transaction(options.pool, (tx) =>
      saveErpConnector(tx, options.kek, { actor, body: request.body }),
    );
    if ('issues' in saved)
      return sendProblem(request, reply, {
        status: 422,
        code: 'INVALID_DEFINITION',
        errors: saved.issues.map((issue) => ({
          path: `/${issue.path.join('/')}`,
          message: issue.message,
        })),
      });
    return viewOf(options, actor.tenantId);
  });
}

function testRoute(app: App, options: ErpRouteOptions) {
  const schema = { tags, response: { 200: testView } };
  app.post('/sales/erp-connector/test', { config, schema }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor)
      return sendDenied(options.audit, request, reply, { status: 403, action: ERP_CONFIGURE });
    return testErpConnector(options, actor);
  });
}

export function erpRoutes(options: ErpRouteOptions): FastifyPluginAsyncZod {
  return async (app) => {
    getRoute(app, options);
    putRoute(app, options);
    testRoute(app, options);
  };
}
