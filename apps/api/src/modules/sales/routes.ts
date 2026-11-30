import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import {
  accessible,
  conflict,
  content,
  createBody,
  DocumentError,
  insertVersion,
  issueDocument,
  type Caller,
  type Options,
} from './documents.ts';
import { sendVersion, useLink } from './delivery.ts';
import { identity, latest, MATCH, recordState, type Snapshot } from './versions.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const path = '/sales/documents';
const config = { permission: 'authenticated' } as const;
const params = z.object({ id: z.guid() });
const version = z.strictObject({ version: z.int().positive() });
const tags = ['sales'];
const documentView = z.object({
  paragraphs: z.array(z.string()),
  discount_percent: content.shape.discount_percent,
  id: z.guid(),
  version: z.int(),
  kind: z.enum(['quote', 'contract']),
  template_key: createBody.shape.template_key,
  title: z.string(),
  state: z.string(),
  created_at: z.iso.datetime(),
});

function caller(request: FastifyRequest): Caller {
  if (!request.access?.userId) throw new DocumentError(403, 'AUTHZ_DENIED');
  return {
    access: request.access,
    actor: { type: 'user', id: request.access.userId, correlationId: request.id },
  };
}
function view(row: Snapshot) {
  return {
    id: row.document_id,
    version: row.version,
    kind: row.kind,
    template_key: row.template_key,
    title: row.title,
    paragraphs: row.paragraphs,
    discount_percent: Number(row.discount_percent),
    state: row.state,
    created_at: row.created_at.toISOString(),
  };
}
function drafts(app: App, options: Options) {
  const headers = z.object({ 'idempotency-key': z.uuid() });
  app.post(
    path,
    { config, schema: { tags, headers, body: createBody, response: { 201: documentView } } },
    async (req, reply) => {
      const user = caller(req);
      const result = await transaction(options.pool, (tx) =>
        issueDocument(tx, options, user, { input: req.body, key: req.headers['idempotency-key'] }),
      );
      return reply.code(201).send(view(result));
    },
  );
  app.get(path + '/:id', { config, schema: { tags, params } }, async (req) => {
    const user = caller(req);
    return view(
      await accessible(
        options,
        user,
        await latest(options.pool, user.access.tenantId, req.params.id),
        'view',
      ),
    );
  });
}
async function withVersion<T>(
  options: Options,
  user: Caller,
  target: { id: string; version: number; action: string },
  work: (tx: PoolClient, row: Snapshot) => Promise<T>,
) {
  return transaction(options.pool, async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      user.access.tenantId + target.id,
    ]);
    const row = await accessible(
      options,
      user,
      await latest(tx, user.access.tenantId, target.id, true),
      target.action,
    );
    if (row.version !== target.version) throw new DocumentError(412, 'DOCUMENT_VERSION_CHANGED');
    return work(tx, row);
  });
}
function revisions(app: App, options: Options) {
  app.post(
    path + '/:id/versions',
    { config, schema: { tags, params, body: content.extend(version.shape) } },
    async (req) => {
      const user = caller(req);
      return withVersion(
        options,
        user,
        { ...req.params, version: req.body.version, action: 'edit' },
        async (tx, row) => {
          if (row.state === 'accepted') return conflict();
          await tx.query(
            `UPDATE sale.document_version SET state='superseded' WHERE ${MATCH}`,
            identity(row),
          );
          await recordState(tx, row, 'superseded', user.actor);
          return view(
            await insertVersion(tx, user, { ...row, ...req.body, version: row.version + 1 }),
          );
        },
      );
    },
  );
}
function reviews(app: App, options: Options) {
  app.post(
    path + '/:id/approve',
    { config, schema: { tags, params, body: version.extend({ approved: z.boolean() }) } },
    async (req) => {
      const user = caller(req);
      return withVersion(
        options,
        user,
        { ...req.params, version: req.body.version, action: 'approve' },
        async (tx, row) => {
          if (row.state !== 'review') return conflict();
          const state = req.body.approved ? 'approving' : 'rejecting';
          await tx.query(`UPDATE sale.document_version SET state=$4 WHERE ${MATCH}`, [
            ...identity(row),
            state,
          ]);
          await recordState(tx, row, state, user.actor);
          return view({ ...row, state });
        },
      );
    },
  );
}
function sends(app: App, options: Options) {
  app.post(
    path + '/:id/send',
    {
      config,
      schema: {
        tags,
        params,
        body: version.extend({ expires_in: z.int().min(1).max(604800).default(604800) }),
      },
    },
    async (req, reply) => {
      reply.header('cache-control', 'no-store');
      const user = caller(req);
      return withVersion(
        options,
        user,
        { ...req.params, version: req.body.version, action: 'send' },
        (tx, row) =>
          sendVersion(tx, options.kek, row, { actor: user.actor, lifetime: req.body.expires_in }),
      );
    },
  );
}
function customer(app: App, options: Options) {
  const counts = new Map<string, number>();
  let minute = 0;
  for (const accept of [false, true]) {
    app.route({
      method: accept ? 'POST' : 'GET',
      url: '/public/sales/documents/:token' + (accept ? '/accept' : ''),
      config: { permission: 'public' },
      schema: {
        tags,
        security: [],
        params: z.object({ token: z.string().max(128) }),
        ...(accept ? { response: { 204: z.null() } } : {}),
      },
      handler: async (req, reply) => {
        reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
        const now = Math.floor(Date.now() / 60000);
        if (now !== minute) {
          minute = now;
          counts.clear();
        }
        const requests = (counts.get(req.ip) ?? 0) + 1;
        if (requests > 60 || (!counts.has(req.ip) && counts.size >= 10000))
          return sendProblem(req, reply, { status: 429, code: 'RATE_LIMITED' });
        counts.set(req.ip, requests);
        const bytes = await transaction(options.pool, (tx) =>
          useLink(tx, options.kek, req.params.token, { accept, correlationId: req.id }),
        );
        return accept ? reply.code(204).send() : reply.type('application/pdf').send(bytes);
      },
    });
  }
}
export function salesRoutes(options: Options): FastifyPluginAsyncZod {
  return async (app) => {
    app.setErrorHandler(async (error, req, reply) => {
      if (!(error instanceof DocumentError)) throw error;
      if (req.access && (error.status === 403 || error.status === 404))
        return sendDenied(options.audit, req, reply, {
          status: error.status,
          action: 'sale.document.access',
        });
      return sendProblem(req, reply, { status: error.status, code: error.code });
    });
    drafts(app, options);
    revisions(app, options);
    reviews(app, options);
    sends(app, options);
    customer(app, options);
  };
}
