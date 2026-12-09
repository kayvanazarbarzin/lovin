// /tasks/boards, /tasks/boards/{id}, /tasks/boards/{id}/stream (SSE), saved views,
// /tasks/{id}/transition and the card extras of T-117 (detail, checklist, subtasks, dependencies,
// comments with mentions, attachments, bulk transition) and the T-119 flow report.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { userLocale } from '../orgs/index.ts';
import type { AuditStore } from '../audit/index.ts';
import { attachmentRoutes, type FileServices } from './attachments.ts';
import { bulkRoute } from './bulk.ts';
import { checklistRoutes } from './checklist.ts';
import { commentRoutes } from './comments.ts';
import { dependencyRoutes } from './dependencies.ts';
import { detailRoute } from './detail.ts';
import { flowReportRoute } from './flow-report.ts';
import { boardWithTasks, listBoards, taskIn } from './repo.ts';
import { createTaskRoute } from './create.ts';
import { subtaskRoutes } from './subtasks.ts';
import * as schema from './schema.ts';
import { streamBoard } from './stream.ts';
import { viewRoutes } from './views.ts';
import {
  transitionTask,
  type BpmEngine,
  type TransitionHook,
  type TransitionOutcome,
} from './transition.ts';

export interface TasksOptions {
  pool: Pool;
  audit: AuditStore;
  engine: BpmEngine;
  /** Rules of other modules for BPM cards of their records, by `related_type` (T-316). */
  hooks?: Record<string, TransitionHook>;
  /** Object storage (+ optional clamd) for attachments; null → upload/download answer 503. */
  files?: FileServices | null;
}

type App = Parameters<FastifyPluginAsyncZod>[0];

function boardRoutes(app: App, options: TasksOptions) {
  const config = { permission: 'tasks.board.view' as const };
  app.get(
    '/tasks/boards',
    { config, schema: { tags: ['tasks'], response: { 200: schema.boardList } } },
    async (request) => {
      if (!request.access) throw new Error('permission guard did not run');
      return listBoards(options.pool, request.access);
    },
  );
  app.get(
    '/tasks/boards/:boardId',
    {
      config,
      schema: {
        tags: ['tasks'],
        params: schema.boardParams,
        querystring: schema.boardQuery,
        response: { 200: schema.board },
      },
    },
    async (request, reply) => {
      if (!request.access) throw new Error('permission guard did not run');
      const locale = await userLocale(options.pool, request.access);
      const board = await boardWithTasks(
        options.pool,
        request.access,
        request.params.boardId,
        locale,
      );
      if (!board)
        return sendDenied(options.audit, request, reply, {
          status: 404,
          action: 'tasks.board.view',
        });
      return { ...board, swimlane_by: request.query.swimlane ?? board.swimlane_by };
    },
  );
}

function streamRoute(app: App, options: TasksOptions) {
  const config = { permission: 'tasks.board.view' as const };
  app.get(
    '/tasks/boards/:boardId/stream',
    { config, schema: { tags: ['tasks'], params: schema.boardParams } },
    async (request, reply) => {
      const access = request.access;
      if (!access) throw new Error('permission guard did not run');
      if (!(await boardWithTasks(options.pool, access, request.params.boardId, 'fa'))) {
        return sendDenied(options.audit, request, reply, {
          status: 404,
          action: 'tasks.board.view',
        });
      }
      await streamBoard(options.pool, request, reply, { access, boardId: request.params.boardId });
      return reply;
    },
  );
}

function transitionRoute(app: App, options: TasksOptions) {
  const routeSchema = {
    tags: ['tasks'],
    params: schema.taskParams,
    body: schema.transitionBody,
    response: { 200: schema.task },
  };
  const config = { permission: 'tasks.task.transition' as const };
  app.post('/tasks/:id/transition', { config, schema: routeSchema }, async (request, reply) => {
    const access = request.access;
    if (!access?.userId)
      return sendDenied(options.audit, request, reply, {
        status: 403,
        action: 'tasks.task.transition',
      });
    const outcome = await transitionTask(
      options,
      { access, actorId: access.userId, correlationId: request.id },
      {
        id: request.params.id,
        targetColumnId: request.body.target_column_id,
        expectedVersion: request.body.expected_version,
        ...(request.body.form_data ? { formData: request.body.form_data } : {}),
      },
    );
    if (outcome.kind === 'done')
      return taskIn(outcome.task, await userLocale(options.pool, access));
    return sendOutcome(options.audit, { request, reply }, outcome);
  });
}

type Exchange = { request: FastifyRequest; reply: FastifyReply };

type Refused = Exclude<TransitionOutcome, { kind: 'done' }>;

function sendOutcome(audit: AuditStore, { request, reply }: Exchange, outcome: Refused) {
  if (outcome.kind === 'not_found')
    return sendDenied(audit, request, reply, { status: 404, action: 'tasks.task.transition' });
  if (outcome.kind === 'invalid_form')
    return sendProblem(request, reply, {
      status: 422,
      code: 'FORM_INVALID',
      errors: outcome.errors,
    });
  if (outcome.kind === 'precondition')
    return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
  // The refused attempt is already audited (task.transition row + audit entry).
  if (outcome.kind === 'forbidden')
    return sendProblem(request, reply, { status: 403, code: 'AUTHZ_DENIED' });
  return sendProblem(request, reply, {
    status: 409,
    code: 'TRANSITION_REJECTED',
    detail: outcome.reason,
  });
}

export function tasksRoutes(options: TasksOptions): FastifyPluginAsyncZod {
  return async (app) => {
    boardRoutes(app, options);
    streamRoute(app, options);
    viewRoutes(app, options);
    transitionRoute(app, options);
    bulkRoute(app, options);
    detailRoute(app, options);
    checklistRoutes(app, options);
    createTaskRoute(app, options);
    subtaskRoutes(app, options);
    dependencyRoutes(app, options);
    commentRoutes(app, options);
    flowReportRoute(app, options);
    await attachmentRoutes(app, { ...options, files: options.files ?? null });
  };
}
