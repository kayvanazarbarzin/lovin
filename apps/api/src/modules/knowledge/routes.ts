import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { MEDIA_TYPES } from './formats.ts';
import { findDocument, listDocuments } from './repo.ts';
import { retrieve } from './retrieve.ts';
import {
  idParams,
  knowledgeDocument,
  listQuery,
  searchHit,
  searchQuery,
  uploadQuery,
  versionQuery,
} from './schema.ts';
import { removeDocument, uploadDocument, uploadVersion, type KnowledgeOptions } from './upload.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const PATH = '/knowledge/documents';
const VIEW = 'ai.knowledge.view';
const INGEST = 'ai.knowledge.ingest';
const tags = ['knowledge'];
const publicDocument = (row: z.infer<typeof knowledgeDocument>) => knowledgeDocument.parse(row);

function reads(app: App, options: KnowledgeOptions) {
  app.get(
    PATH,
    {
      config: { permission: VIEW },
      schema: { tags, querystring: listQuery, response: { 200: knowledgeDocument.array() } },
    },
    (request) => {
      if (!request.access) throw new Error('permission guard did not run');
      return listDocuments(options.pool, request.access, request.query.status);
    },
  );
  app.get(
    PATH + '/:id',
    {
      config: { permission: VIEW },
      schema: { tags, params: idParams, response: { 200: knowledgeDocument } },
    },
    async (request, reply) => {
      if (!request.access) throw new Error('permission guard did not run');
      const target = { id: request.params.id, permission: VIEW };
      const row = await findDocument(options.pool, request.access, target);
      if (!row) return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
      return publicDocument(row);
    },
  );
  app.delete(
    PATH + '/:id',
    {
      config: { permission: 'ai.knowledge.delete' },
      schema: { tags, params: idParams, response: { 204: z.null() } },
    },
    (request, reply) => removeDocument(options, { request, reply }, request.params.id),
  );
}

/** Hybrid search over the knowledge the caller may retrieve (same ACL as RAG answers). */
function search(app: App, options: KnowledgeOptions) {
  app.get(
    '/knowledge/search',
    {
      config: { permission: VIEW },
      schema: { tags, querystring: searchQuery, response: { 200: searchHit.array() } },
    },
    async (request, reply) => {
      if (!request.access) throw new Error('permission guard did not run');
      const embed = options.embed;
      if (!embed)
        return sendProblem(request, reply, { status: 503, code: 'SEARCH_NOT_CONFIGURED' });
      const { q, k } = request.query;
      return retrieve({ pool: options.pool, embed }, request.access, q, { k });
    },
  );
}

function uploadRoutes(app: App, options: KnowledgeOptions) {
  app.post(
    PATH,
    {
      config: { permission: INGEST },
      schema: { tags, querystring: uploadQuery, response: { 201: knowledgeDocument } },
    },
    (request, reply) => uploadDocument(options, { request, reply }, request.query),
  );
  app.post(
    PATH + '/:id/versions',
    {
      config: { permission: INGEST },
      schema: {
        tags,
        params: idParams,
        querystring: versionQuery,
        response: { 200: knowledgeDocument },
      },
    },
    (request, reply) =>
      uploadVersion(
        options,
        { request, reply },
        { id: request.params.id, title: request.query.title },
      ),
  );
}

/** Own child context: the raw-body parsers apply to the upload routes only. */
function uploads(app: App, options: KnowledgeOptions) {
  return app.register(async (child) => {
    child.removeAllContentTypeParsers();
    child.addContentTypeParser(Object.values(MEDIA_TYPES), (_request, payload, done) =>
      done(null, payload),
    );
    uploadRoutes(child, options);
  });
}

export function knowledgeRoutes(options: KnowledgeOptions): FastifyPluginAsyncZod {
  return async (app) => {
    reads(app, options);
    search(app, options);
    await uploads(app, options);
  };
}
