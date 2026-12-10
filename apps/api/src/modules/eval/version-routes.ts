// Golden-set versions (T-402): `POST /eval/suites/{id}/versions` saves the case list from the editor
// or a JSON file, `POST /eval/suites/{id}/import` reads a CSV file (text/csv, ≤ 4 MiB, ≤ 2000 rows)
// — both all or nothing, as the next immutable version, and both need `If-Match` (stale = 412).
// Bad cases → 422 with `/cases/<index>/<field>` or `/rows/<row>/<column>`; nothing is saved.
// `GET /eval/suites/{id}/versions/{number}` returns one version with its cases.
import type { Access } from '@lavin/authz';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { readCaseCsv } from './case-csv.ts';
import { finishCases, type GoldenCase } from './cases.ts';
import { actorOf, type Actor } from './changes.ts';
import type { EvalOptions } from './options.ts';
import {
  idParams,
  ifMatch,
  suiteView,
  toVersionView,
  versionCreate,
  versionDetail,
  versionOf,
  versionParams,
} from './schemas.ts';
import { sendSuite } from './suite-routes.ts';
import { addVersion, findSuite, readVersion, EDIT, VIEW, type VersionRow } from './suites.ts';

const tags = ['eval'];
/** 2000 cases with long conversations do not fit Fastify's 1 MiB default. */
const MAX_BODY = 4 * 1_048_576;

interface NewVersion {
  id: string;
  version: number;
  source: VersionRow['source'];
  note: string;
  cases: GoldenCase[];
}

function saveVersion(options: EvalOptions, actor: Actor, input: NewVersion) {
  return transaction(options.pool, async (tx) => {
    const suite = await findSuite(tx, actor.access, { id: input.id, permission: EDIT, lock: true });
    if (!suite) return 'missing' as const;
    if (Number(suite.version) !== input.version) return 'stale' as const;
    return addVersion(tx, actor, { suite, ...input });
  });
}

async function finish(
  options: EvalOptions,
  context: { request: FastifyRequest; reply: FastifyReply; actor: Actor },
  input: NewVersion,
) {
  const { request, reply } = context;
  const saved = await saveVersion(options, context.actor, input);
  if (saved === 'missing')
    return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
  if (saved === 'stale')
    return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
  return sendSuite(reply, saved, 201);
}

function versionRoute(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: EDIT } as const;
    const body = versionCreate;
    const schema = { tags, params: idParams, headers: ifMatch, body, response: { 201: suiteView } };
    app.post(
      '/eval/suites/:id/versions',
      { config, schema, bodyLimit: MAX_BODY },
      async (request, reply) => {
        const actor = actorOf(request);
        if (!actor) return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
        const finished = finishCases(request.body.cases);
        if (finished.issues.length) {
          const errors = finished.issues.map((issue) => ({
            path: `/cases/${issue.index - 1}/${issue.field}`,
            message: issue.code,
          }));
          return sendProblem(request, reply, { status: 422, code: 'INVALID_CASES', errors });
        }
        return finish(
          options,
          { request, reply, actor },
          {
            id: request.params.id,
            version: versionOf(request.headers['if-match']),
            source: request.body.source,
            note: request.body.note,
            cases: finished.cases,
          },
        );
      },
    );
  };
}

function importRoute(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    app.addContentTypeParser(
      'text/csv',
      { parseAs: 'string', bodyLimit: MAX_BODY },
      (_request, body, done) => done(null, body),
    );
    const config = { permission: EDIT } as const;
    const params = idParams;
    const response = { 201: suiteView };
    const schema = { tags, params, headers: ifMatch, body: z.string(), response };
    app.post('/eval/suites/:id/import', { config, schema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor) return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      const read = readCaseCsv(request.body);
      if (read.issues.length) {
        const errors = read.issues.map((issue) => ({
          path: `/rows/${issue.line}/${issue.column}`,
          message: issue.code,
        }));
        return sendProblem(request, reply, { status: 422, code: 'INVALID_ROWS', errors });
      }
      return finish(
        options,
        { request, reply, actor },
        {
          id: request.params.id,
          version: versionOf(request.headers['if-match']),
          source: 'csv',
          note: '',
          cases: read.cases,
        },
      );
    });
  };
}

function readRoute(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: VIEW } as const;
    const schema = { tags, params: versionParams, response: { 200: versionDetail } };
    app.get('/eval/suites/:id/versions/:number', { config, schema }, async (request, reply) => {
      const access = request.access as Access;
      const suite = await findSuite(options.pool, access, {
        id: request.params.id,
        permission: VIEW,
      });
      const found = suite
        ? await readVersion(options.pool, { suiteId: suite.id, number: request.params.number })
        : undefined;
      if (!suite) return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
      if (!found) return sendProblem(request, reply, { status: 404, code: 'NOT_FOUND' });
      return { ...toVersionView(found.version), cases: found.cases };
    });
  };
}

export function versionRoutes(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(versionRoute(options));
    await app.register(importRoute(options));
    await app.register(readRoute(options));
  };
}
