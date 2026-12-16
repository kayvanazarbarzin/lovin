// Ad platform connectors for the system admin (T-508, MKT-008, behind `feature.marketing.ads`,
// permission `admin.integrations.manage`): `GET /marketing/ad-connectors` (every ad account with
// its connector state and definition without secrets), `PUT /marketing/ad-connectors/{id}` (the
// definition; secrets are write-only and kept when left out; 422 INVALID_DEFINITION) and
// `POST /marketing/ad-connectors/{id}/test` (one pull that saves nothing). Accounts outside the
// caller's scope are "not found". Registered only when the API has the KEK.
import type { Access } from '@lavin/authz';
import { ADS_SECRETS, adsHttpSecretsSchema, adsHttpTemplateSchema } from '@lavin/settings';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import {
  CONFIGURE,
  connectorAccounts,
  definitionView,
  saveConnector,
  storedDefinition,
  type ConnectorAccount,
} from './ad-connector.ts';
import { testConnector } from './ad-pull.ts';
import { FEATURE } from './ads.ts';
import { actorOf, type ConnectorDeps, type MarketingOptions } from './options.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];

const tags = ['marketing'];
const config = { permission: CONFIGURE, feature: FEATURE } as const;
const idParams = z.object({ id: z.guid() });
const instant = z.string().nullable();

const stateView = z.object({
  enabled: z.boolean(),
  health: z.enum(['unknown', 'up', 'down']),
  health_detail: z.string().nullable(),
  checked_at: instant,
  pulled_at: instant,
  synced_through: z.iso.date().nullable(),
  failures: z.int(),
  retry_at: instant,
});
const connectorView = z.object({
  id: z.guid(),
  platform: z.string(),
  external_id: z.string(),
  name: z.string(),
  currency: z.string(),
  connector: stateView.nullable(),
  definition: adsHttpTemplateSchema
    .extend({ secrets_set: z.array(z.enum(ADS_SECRETS)) })
    .nullable(),
});
const connectorPut = z.strictObject({
  enabled: z.boolean(),
  definition: adsHttpTemplateSchema,
  secrets: adsHttpSecretsSchema.default({}),
});
const testView = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    from: z.iso.date(),
    to: z.iso.date(),
    rows: z.int(),
    unknown: z.int(),
  }),
  z.object({ ok: z.literal(false), detail: z.string() }),
]);

const iso = (value: string | null) => (value ? new Date(value).toISOString() : null);

async function viewOf(
  deps: ConnectorDeps & MarketingOptions,
  row: ConnectorAccount,
  tenantId: string,
) {
  const definition = await storedDefinition(deps.pool, deps.kek, { tenantId, id: row.id });
  const state = row.connector;
  return {
    id: row.id,
    platform: row.platform,
    external_id: row.external_id,
    name: row.name,
    currency: row.currency,
    connector: state
      ? {
          ...state,
          checked_at: iso(state.checked_at),
          pulled_at: iso(state.pulled_at),
          retry_at: iso(state.retry_at),
        }
      : null,
    definition: definitionView(definition),
  };
}

function listRoute(app: App, options: MarketingOptions, deps: ConnectorDeps) {
  const response = { 200: z.object({ items: z.array(connectorView) }) };
  app.get('/marketing/ad-connectors', { config, schema: { tags, response } }, async (request) => {
    const access = request.access as Access;
    const rows = await connectorAccounts(options.pool, access);
    const both = { ...options, ...deps };
    return { items: await Promise.all(rows.map((row) => viewOf(both, row, access.tenantId))) };
  });
}

function putRoute(app: App, options: MarketingOptions, deps: ConnectorDeps) {
  const schema = { tags, params: idParams, body: connectorPut, response: { 200: connectorView } };
  app.put('/marketing/ad-connectors/:id', { config, schema }, async (request, reply) => {
    const actor = actorOf(request);
    const [account] = actor
      ? await connectorAccounts(options.pool, actor.access, request.params.id)
      : [];
    if (!actor || !account)
      return sendDenied(options.audit, request, reply, { status: 404, action: CONFIGURE });
    const saved = await transaction(options.pool, (tx) =>
      saveConnector(tx, deps.kek, { actor, account, body: request.body }),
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
    const [updated] = await connectorAccounts(options.pool, actor.access, account.id);
    return viewOf({ ...options, ...deps }, updated ?? account, actor.access.tenantId);
  });
}

function testRoute(app: App, options: MarketingOptions, deps: ConnectorDeps) {
  const schema = { tags, params: idParams, response: { 200: testView } };
  app.post('/marketing/ad-connectors/:id/test', { config, schema }, async (request, reply) => {
    const actor = actorOf(request);
    const [account] = actor
      ? await connectorAccounts(options.pool, actor.access, request.params.id)
      : [];
    if (!actor || !account)
      return sendDenied(options.audit, request, reply, { status: 404, action: CONFIGURE });
    return testConnector({ pool: options.pool, ...deps }, account.id);
  });
}

export function adConnectorRoutes(
  options: MarketingOptions,
  deps: ConnectorDeps,
): FastifyPluginAsyncZod {
  return async (app) => {
    listRoute(app, options, deps);
    putRoute(app, options, deps);
    testRoute(app, options, deps);
  };
}
