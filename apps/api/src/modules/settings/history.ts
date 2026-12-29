// GET /admin/settings/{key}/versions (history for the admin UI) and POST /admin/settings/{key}/test
// (validate + test hook, nothing stored). History needs only tenant-wide view rights, so a second
// approver without change rights can still review what is pending.
import { secretFingerprints, settingRef, versionHistory } from '@lavin/settings';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { authorize, CHANGE_GUARD, type Module } from './authorize.ts';
import * as schema from './schema.ts';
import { tenantWide, testSetting } from './service.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const VIEW = 'admin.settings.view' as const;

export function historyRoute(app: App, module: Module) {
  const routeSchema = {
    tags: ['admin'],
    params: schema.keyParams,
    querystring: schema.historyQuery,
    response: { 200: schema.historyEntry.array() },
  };
  const config = { permission: VIEW };
  app.get(
    '/admin/settings/:key/versions',
    { config, schema: routeSchema },
    async (request, reply) => {
      const access = request.access;
      if (!access) throw new Error('permission guard did not run');
      if (!tenantWide(access, VIEW)) {
        return sendDenied(module.options.audit, request, reply, { status: 403, action: VIEW });
      }
      const definition = module.definitions.get(request.params.key);
      if (!definition) return sendProblem(request, reply, { status: 404, code: 'SETTING_UNKNOWN' });
      const ref = settingRef(definition, access.tenantId, request.query.environment);
      const entries = await versionHistory(module.options.pool, ref, request.query.limit);
      const isSecret = definition.valueType === 'secret_ref';
      const names = isSecret ? entries.map((entry) => String(entry.value)) : [];
      const fingerprints = await secretFingerprints(module.options.pool, access.tenantId, names);
      return entries.map((entry) => ({
        version: entry.version,
        status: entry.status,
        value: isSecret ? (fingerprints.get(String(entry.value)) ?? null) : entry.value,
        actor_id: entry.actor_id,
        approved_by: entry.approved_by,
        created_at: entry.created_at.toISOString(),
        activated_at: entry.activated_at?.toISOString() ?? null,
      }));
    },
  );
}

export function testRoute(app: App, module: Module) {
  const routeSchema = {
    tags: ['admin'],
    params: schema.keyParams,
    body: schema.testBody,
    response: { 200: schema.testResult },
  };
  app.post(
    '/admin/settings/:key/test',
    { config: CHANGE_GUARD, schema: routeSchema },
    async (request, reply) => {
      const allowed = await authorize(module, request, reply, 'admin.settings.change');
      if (!allowed) return reply;
      const { pool, testActions, testTimeoutMs } = module.options;
      const deps = { pool, testActions: testActions ?? {}, testTimeoutMs: testTimeoutMs ?? 15_000 };
      const result = await testSetting(deps, allowed.caller, {
        definition: allowed.definition,
        value: request.body.value,
        environment: request.body.environment,
      });
      if ('kind' in result) {
        if (result.kind === 'done') throw new Error('a test never stores a value');
        return sendProblem(request, reply, result);
      }
      return result;
    },
  );
}
