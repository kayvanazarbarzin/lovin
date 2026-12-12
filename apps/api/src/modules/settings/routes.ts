// /admin/settings*. Tenant-wide grants only: a team-scoped admin grant does not reach installation
// or tenant settings. Values of secret_ref settings are shown as the secret's fingerprint.
import {
  activeValues,
  ASSIGNMENT_RULES_TEST,
  checkLeadScoring,
  LEAD_SCORING_TEST,
  secretFingerprints,
  type SettingDefinition,
} from '@lavin/settings';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { sendDenied } from '../../deny.ts';
import { assignmentRulesTest } from '../crm/index.ts';
import { sendProblem } from '../../problem.ts';
import * as schema from './schema.ts';
import { authorize, type Module, type SettingsOptions } from './authorize.ts';
import { endpointTests } from './endpoint-tests.ts';
import { fileEndpointTests } from './file-tests.ts';
import { historyRoute, testRoute } from './history.ts';
import { secretRoute } from './secrets.ts';
import {
  approveSetting,
  changeSetting,
  rollbackSetting,
  tenantWide,
  type Outcome,
} from './service.ts';

export type { SettingsOptions } from './authorize.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
type Request = FastifyRequest<{ Params: { key: string } }>;
type WritePermission = 'admin.settings.change' | 'admin.settings.approve';

export function settingsRoutes(options: SettingsOptions): FastifyPluginAsyncZod {
  const module = {
    options: {
      ...options,
      testActions: {
        ...options.testActions,
        [LEAD_SCORING_TEST]: checkLeadScoring,
        [ASSIGNMENT_RULES_TEST]: assignmentRulesTest(options.pool),
        ...fileEndpointTests(options),
        ...endpointTests(options.internalHosts ?? []),
      },
    },
    definitions: new Map(options.definitions.map((d) => [d.key, d])),
  };
  return async (app) => {
    listRoute(app, options);
    changeRoute(app, module);
    approveRoute(app, module);
    rollbackRoute(app, module);
    historyRoute(app, module);
    testRoute(app, module);
    secretRoute(app, options);
  };
}

async function respond(module: Module, request: Request, reply: FastifyReply, outcome: Outcome) {
  if (outcome.kind === 'done') {
    return reply.code(outcome.result.status === 'active' ? 200 : 202).send(outcome.result);
  }
  if (outcome.status === 403) {
    const action = request.routeOptions.config.permission ?? 'admin.settings.change';
    return sendDenied(module.options.audit, request, reply, { ...outcome, status: 403, action });
  }
  return sendProblem(request, reply, outcome);
}

function writeRoute(permission: WritePermission, pending = true) {
  const result = pending
    ? { 200: schema.changeResult, 202: schema.changeResult }
    : { 200: schema.changeResult };
  return {
    config: { permission },
    schema: { tags: ['admin'], params: schema.keyParams, response: result },
  };
}

function changeRoute(app: App, module: Module) {
  const base = writeRoute('admin.settings.change');
  const schemas = { ...base.schema, headers: schema.ifMatch, body: schema.changeBody };
  app.put('/admin/settings/:key', { ...base, schema: schemas }, async (request, reply) => {
    const allowed = await authorize(module, request, reply, 'admin.settings.change');
    if (!allowed) return reply;
    const { pool, testActions, testTimeoutMs } = module.options;
    const deps = { pool, testActions: testActions ?? {}, testTimeoutMs: testTimeoutMs ?? 15_000 };
    const outcome = await changeSetting(deps, allowed.caller, {
      definition: allowed.definition,
      value: request.body.value,
      environment: request.body.environment,
      expected: request.headers['if-match'],
    });
    return respond(module, request, reply, outcome);
  });
}

function approveRoute(app: App, module: Module) {
  const base = writeRoute('admin.settings.approve', false);
  const schemas = { ...base.schema, body: schema.approveBody };
  app.post('/admin/settings/:key/approve', { ...base, schema: schemas }, async (request, reply) => {
    const allowed = await authorize(module, request, reply, 'admin.settings.approve');
    if (!allowed) return reply;
    const outcome = await approveSetting(module.options.pool, allowed.caller, {
      definition: allowed.definition,
      ...request.body,
    });
    return respond(module, request, reply, outcome);
  });
}

function rollbackRoute(app: App, module: Module) {
  const base = writeRoute('admin.settings.change');
  const schemas = { ...base.schema, body: schema.rollbackBody };
  app.post(
    '/admin/settings/:key/rollback',
    { ...base, schema: schemas },
    async (request, reply) => {
      const allowed = await authorize(module, request, reply, 'admin.settings.change');
      if (!allowed) return reply;
      const outcome = await rollbackSetting(module.options.pool, allowed.caller, {
        definition: allowed.definition,
        toVersion: request.body.to_version,
        environment: request.body.environment,
      });
      return respond(module, request, reply, outcome);
    },
  );
}

function listRoute(app: App, options: SettingsOptions) {
  const config = { permission: 'admin.settings.view' as const };
  const routeSchema = {
    tags: ['admin'],
    querystring: schema.listQuery,
    response: { 200: schema.setting.array() },
  };
  app.get('/admin/settings', { config, schema: routeSchema }, async (request, reply) => {
    const access = request.access;
    if (!access) throw new Error('permission guard did not run');
    if (!tenantWide(access, 'admin.settings.view')) {
      const refusal = { status: 403, action: 'admin.settings.view' } as const;
      return sendDenied(options.audit, request, reply, refusal);
    }
    return listSettings(options, access.tenantId, request.query);
  });
}

async function listSettings(
  options: SettingsOptions,
  tenantId: string,
  query: { namespace?: string | undefined; environment: 'dev' | 'stage' | 'prod' },
) {
  const visible = options.definitions.filter(
    (item) => !query.namespace || item.key.startsWith(query.namespace + '.'),
  );
  const keys = visible.map((item) => item.key);
  const values = await activeValues(options.pool, tenantId, query.environment, keys);
  const valueOf = (item: SettingDefinition) => {
    const active = values.get(item.key);
    return active ? active.value : (item.defaultValue ?? null);
  };
  const secretNames = visible
    .filter((item) => item.valueType === 'secret_ref')
    .map(valueOf)
    .filter((name): name is string => typeof name === 'string');
  const fingerprints = await secretFingerprints(options.pool, tenantId, secretNames);
  return visible.map((item) => {
    const value = valueOf(item);
    const isSecret = item.valueType === 'secret_ref';
    return {
      key: item.key,
      label_fa: item.labelFa,
      value_type: item.valueType,
      ...(item.options ? { options: [...item.options] } : {}),
      value: isSecret ? (fingerprints.get(typeof value === 'string' ? value : '') ?? null) : value,
      version: values.get(item.key)?.version ?? 0,
      sensitivity: item.sensitivity,
      requires_restart: item.requiresRestart,
      has_test: Boolean(item.testAction),
    };
  });
}
