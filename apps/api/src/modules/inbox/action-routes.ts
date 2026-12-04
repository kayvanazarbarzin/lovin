// Inbox actions (T-209): assign and merge need `channels.inbox.assign`; tags, notes, replies and the
// AI/human takeover need `channels.message.send`, each in the conversation's scope. Every action is
// audited and evented in its transaction (change.ts); optional `If-Match: "<version>"` → 412.
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { RoutePermission } from '../../app.ts';
import {
  addNote,
  ASSIGN,
  assign,
  assignBody,
  merge,
  mergeBody,
  noteBody,
  setTags,
  tagsBody,
  takeover,
  takeoverBody,
} from './actions.ts';
import {
  changeConversation,
  changeSchema,
  ifMatchHeaders,
  type InboxOptions,
  type Work,
} from './change.ts';
import { SEND } from './conversations.ts';
import { replyBody, sendReply } from './reply.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];

interface ActionRoute<T extends z.ZodType> {
  method: 'POST' | 'PUT';
  path: string;
  permission: RoutePermission;
  /** Audit action. */
  action: string;
  body: T;
  work: (body: z.infer<T>) => Work;
  status?: number;
}

function register<T extends z.ZodType>(app: App, options: InboxOptions, route: ActionRoute<T>) {
  const status = route.status ?? 200;
  app.route({
    method: route.method,
    url: `/inbox/conversations/:id/${route.path}`,
    config: { permission: route.permission },
    schema: {
      tags: ['inbox'],
      params: z.object({ id: z.guid() }),
      headers: ifMatchHeaders,
      body: route.body,
      response: { [status]: changeSchema },
    },
    handler: (request, reply) =>
      changeConversation(
        options,
        route,
        route.work(request.body as z.infer<T>),
        status,
      )(request as FastifyRequest<{ Params: { id: string } }>, reply),
  });
}

export function actionRoutes(options: InboxOptions): FastifyPluginAsyncZod {
  const at = (permission: RoutePermission, action: string) => ({ permission, action });
  return async (app) => {
    const add = <T extends z.ZodType>(route: ActionRoute<T>) => register(app, options, route);
    const assignAction = at(ASSIGN, 'inbox.conversation.assign');
    add({ method: 'POST', path: 'assign', ...assignAction, body: assignBody, work: assign });
    const mergeAction = at(ASSIGN, 'inbox.conversation.merge');
    add({ method: 'POST', path: 'merge', ...mergeAction, body: mergeBody, work: merge });
    const tagAction = at(SEND, 'inbox.conversation.tag');
    add({ method: 'PUT', path: 'tags', ...tagAction, body: tagsBody, work: setTags });
    const noteAction = at(SEND, 'inbox.conversation.note');
    add({
      method: 'POST',
      path: 'notes',
      ...noteAction,
      body: noteBody,
      work: addNote,
      status: 201,
    });
    const takeoverAction = at(SEND, 'inbox.conversation.takeover');
    add({
      method: 'POST',
      path: 'takeover',
      ...takeoverAction,
      body: takeoverBody,
      work: takeover,
    });
    const replyAction = at(SEND, 'inbox.conversation.reply');
    add({
      method: 'POST',
      path: 'messages',
      ...replyAction,
      body: replyBody,
      work: sendReply,
      status: 202,
    });
  };
}
