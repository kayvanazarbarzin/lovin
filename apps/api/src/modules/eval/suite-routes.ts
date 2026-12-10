// /eval/suites (T-402): list and read golden sets, create one in a business unit. Out of scope =
// 404 + audit; a suite in a unit outside the edit scope = 403 + audit; unknown unit = 422; a key
// already used in the tenant = 409. ETag = the suite's row version.
import type { Access } from '@lavin/authz';
import type { FastifyReply } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { actorOf } from './changes.ts';
import type { EvalOptions } from './options.ts';
import {
  idParams,
  suiteCreate,
  suiteDetail,
  suiteView,
  toSuiteView,
  toVersionView,
} from './schemas.ts';
import {
  createSuite,
  findSuite,
  listSuites,
  listVersions,
  unitForCreate,
  EDIT,
  VIEW,
  type SuiteRow,
} from './suites.ts';

const tags = ['eval'];

export const sendSuite = (reply: FastifyReply, row: SuiteRow, status = 200) =>
  reply.code(status).header('etag', `"${row.version}"`).send(toSuiteView(row));

function readRoutes(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: VIEW } as const;
    const list = { tags, response: { 200: z.object({ items: z.array(suiteView) }) } };
    app.get('/eval/suites', { config, schema: list }, async (request) => {
      const rows = await listSuites(options.pool, request.access as Access);
      return { items: rows.map(toSuiteView) };
    });
    const read = { tags, params: idParams, response: { 200: suiteDetail } };
    app.get('/eval/suites/:id', { config, schema: read }, async (request, reply) => {
      const access = request.access as Access;
      const row = await findSuite(options.pool, access, {
        id: request.params.id,
        permission: VIEW,
      });
      if (!row) return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
      const versions = await listVersions(options.pool, row.id);
      return reply
        .header('etag', `"${row.version}"`)
        .send({ ...toSuiteView(row), versions: versions.map(toVersionView) });
    });
  };
}

function createRoute(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: EDIT } as const;
    const schema = { tags, body: suiteCreate, response: { 201: suiteView } };
    app.post('/eval/suites', { config, schema }, async (request, reply) => {
      const actor = actorOf(request);
      const { business_unit_id: unitId, key, name } = request.body;
      const unit = actor
        ? await unitForCreate(options.pool, actor.access, { unitId, ownerId: actor.actorId })
        : 'denied';
      if (!actor || unit === 'denied')
        return sendDenied(options.audit, request, reply, { status: 403, action: EDIT });
      if (unit === 'unknown')
        return sendProblem(request, reply, { status: 422, code: 'UNKNOWN_BUSINESS_UNIT' });
      const created = await transaction(options.pool, (tx) =>
        createSuite(tx, actor, { key, name, businessUnitId: unitId }),
      );
      if (created === 'key_taken')
        return sendProblem(request, reply, { status: 409, code: 'SUITE_KEY_TAKEN' });
      return sendSuite(reply, created, 201);
    });
  };
}

export function suiteRoutes(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(readRoutes(options));
    await app.register(createRoute(options));
  };
}
