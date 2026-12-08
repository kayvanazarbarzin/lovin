// Saving a draft version and rolling back (T-315), both under `content.draft.edit` with
// `If-Match: "<draft version>"`: hidden or someone else's draft for an own-scope writer = 404 +
// audit, stale = 412, unknown version to restore = 404 VERSION_NOT_FOUND, asset problems 409/422.
// Both answer 201 with the draft detail of the new version.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { assetActor, type ContentDeps } from './asset-http.ts';
import { EDIT } from './content-record.ts';
import { draftBody } from './draft-body.ts';
import { sendDetail } from './draft-http.ts';
import { draftDetail, draftParams, ifMatch, versionParams } from './draft-schema.ts';
import { saveVersion, type SaveInput, type SaveResult } from './draft-service.ts';

const tags = ['content'];
const config = { permission: EDIT } as const;
type Target = { id: string; version: number };

async function respond(
  options: ContentDeps,
  context: { request: FastifyRequest; reply: FastifyReply },
  input: SaveInput,
) {
  const { request, reply } = context;
  const actor = assetActor(request);
  if (!actor) return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
  const result: SaveResult = await transaction(options.pool, (tx) => saveVersion(tx, actor, input));
  if (result.kind === 'missing')
    return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
  if (result.kind === 'stale')
    return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
  if (result.kind === 'no_version')
    return sendProblem(request, reply, { status: 404, code: 'VERSION_NOT_FOUND' });
  if (result.kind === 'refused') return sendProblem(request, reply, result);
  const detail = { draft: result.draft, blocks: result.saved.body.blocks, status: 201 };
  return sendDetail(reply, options.pool, detail);
}

const target = (id: string, header: string): Target => ({
  id,
  version: Number(header.replace(/\D/g, '')),
});

export function versionRoutes(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const save = {
      tags,
      params: draftParams,
      headers: ifMatch,
      body: draftBody,
      response: { 201: draftDetail },
    };
    app.post('/drafts/:id/versions', { config, schema: save }, async (request, reply) => {
      const input = target(request.params.id, request.headers['if-match']);
      return respond(options, { request, reply }, { ...input, body: request.body });
    });
    const rollback = {
      tags,
      params: versionParams,
      headers: ifMatch,
      response: { 201: draftDetail },
    };
    app.post(
      '/drafts/:id/versions/:number/rollback',
      { config, schema: rollback },
      async (request, reply) => {
        const input = target(request.params.id, request.headers['if-match']);
        return respond(
          options,
          { request, reply },
          { ...input, restoreFrom: request.params.number },
        );
      },
    );
  };
}
