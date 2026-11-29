import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FlowableClient } from '@lavin/workflow-facade';
import type { Pool } from 'pg';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import { approve, rollback, submit } from './deployment.ts';
import {
  DefinitionError,
  saveDraft,
  simulateDraft,
  validateDraft,
  type Caller,
} from './lifecycle.ts';
import { findDefinition, listDefinitions } from './repo.ts';
import { definition, draftBody, idParams, sampleBody, simulation } from './schema.ts';

export interface WorkflowOptions {
  pool: Pool;
  audit: AuditStore;
  engine: Pick<FlowableClient, 'deployVersion'> | null;
}

type App = Parameters<FastifyPluginAsyncZod>[0];
const PATH = '/workflows/definitions';
const DESIGN = 'bpm.definition.design';
const DEPLOY = 'bpm.definition.deploy';
const ROLLBACK = 'bpm.definition.rollback';
const tags = ['workflows'];
const idempotency = z.object({ 'idempotency-key': z.string().min(1).max(128).optional() });

async function act<T>(
  options: WorkflowOptions,
  exchange: { request: FastifyRequest; reply: FastifyReply },
  complete: (caller: Caller) => Promise<T>,
): Promise<Exclude<T, DefinitionError> | undefined> {
  const { request, reply } = exchange;
  const access = request.access;
  const action = request.routeOptions.config.permission ?? DESIGN;
  try {
    if (!access?.userId) throw new DefinitionError(403, 'AUTHZ_DENIED');
    const result = await complete({ access, userId: access.userId, correlationId: request.id });
    if (result instanceof DefinitionError) throw result;
    return result as Exclude<T, DefinitionError>;
  } catch (error) {
    if (!(error instanceof DefinitionError)) throw error;
    if (error.status === 403 || error.status === 404) {
      await sendDenied(options.audit, request, reply, {
        status: error.status,
        action,
        code: error.code,
      });
    } else {
      await sendProblem(request, reply, { status: error.status, code: error.code });
    }
    return undefined;
  }
}

function readSource(app: App, options: WorkflowOptions) {
  app.get(
    PATH + '/:id',
    {
      config: { permission: DESIGN },
      schema: { tags, params: idParams, response: { 200: definition.extend({ xml: z.string() }) } },
    },
    async (request, reply) => {
      if (!request.access) throw new Error('permission guard did not run');
      const row = await findDefinition(options.pool, request.access, request.params.id, DESIGN);
      if (!row) return sendDenied(options.audit, request, reply, { status: 404, action: DESIGN });
      return {
        id: row.id,
        key: row.key,
        version: row.version,
        status: row.status,
        kind: row.kind,
        xml: row.xml,
      };
    },
  );
}

function drafts(app: App, options: WorkflowOptions) {
  app.get(
    PATH,
    {
      config: { permission: 'bpm.definition.view' },
      schema: { tags, response: { 200: definition.array() } },
    },
    (request) => {
      if (!request.access) throw new Error('permission guard did not run');
      return listDefinitions(options.pool, request.access);
    },
  );
  app.post(
    PATH,
    {
      config: { permission: DESIGN },
      bodyLimit: 12_100_000,
      schema: { tags, body: draftBody, response: { 201: definition } },
    },
    async (request, reply) => {
      const result = await act(options, { request, reply }, (caller) =>
        saveDraft(options.pool, caller, request.body),
      );
      return result ? reply.code(201).send(result) : reply;
    },
  );
}

function deploymentRequest(app: App, options: WorkflowOptions) {
  app.post(
    PATH + '/:id/deploy',
    {
      config: { permission: DEPLOY },
      schema: { tags, params: idParams, headers: idempotency, response: { 202: definition } },
    },
    async (request, reply) => {
      const requestKey = request.headers['idempotency-key'];
      const result = await act(options, { request, reply }, (caller) =>
        submit(options.pool, caller, {
          id: request.params.id,
          permission: DEPLOY,
          ...(requestKey ? { requestKey } : {}),
        }),
      );
      return result ? reply.code(202).send(result) : reply;
    },
  );
}

function validationRoutes(app: App, options: WorkflowOptions) {
  app.post(
    PATH + '/:id/validate',
    {
      config: { permission: DESIGN },
      schema: { tags, params: idParams, response: { 200: definition } },
    },
    async (request, reply) => {
      const result = await act(options, { request, reply }, (caller) =>
        validateDraft(options.pool, caller, { id: request.params.id, permission: DESIGN }),
      );
      return result ? reply.send(result) : reply;
    },
  );
  app.post(
    PATH + '/:id/simulate',
    {
      config: { permission: DESIGN },
      bodyLimit: 100_000,
      schema: { tags, params: idParams, body: sampleBody, response: { 200: simulation } },
    },
    async (request, reply) => {
      const result = await act(options, { request, reply }, (caller) =>
        simulateDraft(
          options.pool,
          caller,
          { id: request.params.id, permission: DESIGN },
          request.body.variables,
        ),
      );
      return result ? reply.send(result) : reply;
    },
  );
}

function approvalRoutes(app: App, options: WorkflowOptions) {
  app.post(
    PATH + '/:id/approve',
    {
      config: { permission: DEPLOY },
      schema: { tags, params: idParams, response: { 200: definition } },
    },
    async (request, reply) => {
      const result = await act(options, { request, reply }, (caller) =>
        approve(options, caller, { id: request.params.id, permission: DEPLOY }),
      );
      return result ? reply.send(result) : reply;
    },
  );
  app.post(
    PATH + '/:id/rollback',
    {
      config: { permission: ROLLBACK },
      schema: { tags, params: idParams, response: { 202: definition } },
    },
    async (request, reply) => {
      const result = await act(options, { request, reply }, (caller) =>
        rollback(options.pool, caller, { id: request.params.id, permission: ROLLBACK }),
      );
      return result ? reply.code(202).send(result) : reply;
    },
  );
}

export function workflowRoutes(options: WorkflowOptions): FastifyPluginAsyncZod {
  return async (app) => {
    drafts(app, options);
    readSource(app, options);
    deploymentRequest(app, options);
    validationRoutes(app, options);
    approvalRoutes(app, options);
  };
}
