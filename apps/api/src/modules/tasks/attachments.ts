// Card attachments (T-117, security rules "Files"). Upload: POST /tasks/{id}/attachments?file_name=
// with the raw file as the body and its media type as Content-Type. The tenant's file policy (admin
// settings files.*) sets the size limit (413), the allowed types (415, label and content signature
// must agree) and the antivirus scan. Bytes go to object storage; downloads are presigned URLs of at
// most 5 minutes, given only after authz and only for scanned-clean files (or unscanned ones while
// the antivirus is off).
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { ClamdConfig, ObjectStore } from '@lavin/files';
import { detectFileType, FILE_MEDIA_TYPES, MAX_URL_SECONDS, scanBuffer } from '@lavin/files';
import { readFilePolicy, type FilePolicy } from '@lavin/settings';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit } from '../audit/index.ts';
import { cardOrDeny, type Card, type CardDeps } from './guard.ts';
import { taskParams } from './schema.ts';
import type { App } from './attachment-schema.ts';
import { attachment, ATTACHMENT_COLUMNS, uploadQuery, urlParams } from './attachment-schema.ts';

export interface FileServices {
  store: ObjectStore;
  /** clamd address; null = antivirus configured on but no scanner deployed → files stay pending. */
  clamd: ClamdConfig | null;
}
export interface AttachmentDeps extends CardDeps {
  files: FileServices | null;
}
type Exchange = { request: FastifyRequest; reply: FastifyReply };
type ScanStatus = 'not_scanned' | 'pending' | 'clean' | 'infected';

/** Reads at most `max` bytes; null when the body is larger (the rest is not read). */
async function readLimited(stream: Readable, max: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).length;
    if (size > max) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** Display name only: no path parts or control characters. */
function cleanName(name: string) {
  const base = name.split(/[\\/]/).pop() ?? '';
  return base.replace(/\p{Cc}/gu, '').trim() || 'file';
}

async function scanStatus(files: FileServices, policy: FilePolicy, body: Buffer) {
  if (policy.antivirus === 'off') return { status: 'not_scanned' as const };
  if (!files.clamd) return { status: 'pending' as const, detail: 'no_scanner' };
  const result = await scanBuffer(files.clamd, body);
  if (result.status === 'clean') return { status: 'clean' as const };
  if (result.status === 'infected')
    return { status: 'infected' as const, detail: result.signature };
  return { status: 'pending' as const, detail: 'scanner_unavailable' };
}

async function tooLarge({ request, reply }: Exchange, policy: FilePolicy) {
  reply.header('connection', 'close');
  return sendProblem(request, reply, {
    status: 413,
    code: 'FILE_TOO_LARGE',
    detail: `max ${policy.maxBytes} bytes`,
  });
}

interface Stored {
  correlationId: string;
  card: Card;
  fileName: string;
  fileType: string;
  mediaType: string;
  size: number;
  scan: { status: ScanStatus; detail?: string };
}

function auditUpload(db: Pick<PoolClient, 'query'>, input: Stored, id: string | null) {
  return writeAudit(db, {
    tenant_id: input.card.access.tenantId,
    actor_type: 'user',
    actor_id: input.card.userId,
    action: 'tasks.attachment.upload',
    entity_type: 'task',
    entity_id: input.card.task.id,
    changes: { attachment_id: id, file_type: input.fileType, scan: input.scan },
    outcome: input.scan.status === 'infected' ? 'denied' : 'success',
    correlation_id: input.correlationId,
  });
}

async function save(deps: AttachmentDeps & { files: FileServices }, input: Stored, body: Buffer) {
  const { card } = input;
  const key = `${card.access.tenantId}/tasks/${card.task.id}/${randomUUID()}`;
  await deps.files.store.put(key, body, input.mediaType);
  try {
    return await transaction(deps.pool, async (tx) => {
      const { rows } = await tx.query<z.infer<typeof attachment>>(
        `INSERT INTO task.attachment (tenant_id, task_id, object_key, file_name, file_type, media_type,
           size_bytes, scan_status, scan_detail, uploaded_by, scanned_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, CASE WHEN $8 = 'clean' THEN now() END)
         RETURNING ${ATTACHMENT_COLUMNS}`,
        [
          card.access.tenantId,
          card.task.id,
          key,
          input.fileName,
          input.fileType,
          input.mediaType,
          input.size,
          input.scan.status,
          input.scan.detail ?? null,
          card.userId,
        ],
      );
      const saved = rows[0];
      if (!saved) throw new Error('attachment insert returned no row');
      await auditUpload(tx, input, saved.id);
      return saved;
    });
  } catch (error) {
    await deps.files.store.remove(key).catch(() => undefined);
    throw error;
  }
}

/** Reads and checks the body against the policy; null after a problem has been sent. */
async function receive(exchange: Exchange, policy: FilePolicy) {
  const { request, reply } = exchange;
  const refuse = async (status: number, code: string) => {
    await sendProblem(request, reply, { status, code });
    return null;
  };
  if (Number(request.headers['content-length'] ?? 0) > policy.maxBytes)
    return tooLarge(exchange, policy).then(() => null);
  const body = await readLimited(request.body as Readable, policy.maxBytes);
  if (!body) return tooLarge(exchange, policy).then(() => null);
  if (!body.length) return refuse(422, 'FILE_EMPTY');
  const declared = request.headers['content-type'] ?? '';
  const fileType = detectFileType(body, declared, policy.allowedTypes);
  if (!fileType) return refuse(415, 'FILE_TYPE_NOT_ALLOWED');
  return { body, fileType, mediaType: declared.split(';')[0]?.trim().toLowerCase() ?? '' };
}

async function upload(deps: AttachmentDeps, exchange: Exchange, card: Card) {
  const { request, reply } = exchange;
  const files = deps.files;
  if (!files) return sendProblem(request, reply, { status: 503, code: 'STORAGE_NOT_CONFIGURED' });
  const policy = await readFilePolicy(deps.pool, card.access.tenantId);
  const received = await receive(exchange, policy);
  if (!received) return reply;
  const { body, fileType, mediaType } = received;
  const fileName = cleanName((request.query as z.infer<typeof uploadQuery>).file_name);
  const scan = await scanStatus(files, policy, body);
  const stored: Stored = {
    card,
    fileName,
    fileType,
    mediaType,
    size: body.length,
    scan,
    correlationId: request.id,
  };
  if (scan.status === 'infected') {
    await auditUpload(deps.pool, stored, null);
    return sendProblem(request, reply, { status: 422, code: 'FILE_INFECTED' });
  }
  const saved = await save({ ...deps, files }, stored, body);
  return reply.code(201).send(saved);
}

function uploadRoute(app: App, deps: AttachmentDeps) {
  const schema = {
    tags: ['tasks'],
    params: taskParams,
    querystring: uploadQuery,
    response: { 201: attachment },
  };
  const permission = 'tasks.task.edit';
  app.post('/tasks/:id/attachments', { config: { permission }, schema }, async (request, reply) => {
    const card = await cardOrDeny(deps, { request, reply }, { id: request.params.id, permission });
    return card ? upload(deps, { request, reply }, card) : reply;
  });
}

/** Downloadable now: scanned clean, or never scanned while the tenant's antivirus is off. */
export function downloadable(status: string, policy: Pick<FilePolicy, 'antivirus'>) {
  return status === 'clean' || (status === 'not_scanned' && policy.antivirus === 'off');
}

async function auditDownload(
  deps: CardDeps,
  card: Card,
  input: { attachmentId: string; correlationId: string },
) {
  await transaction(deps.pool, (tx) =>
    writeAudit(tx, {
      tenant_id: card.access.tenantId,
      actor_type: 'user',
      actor_id: card.userId,
      action: 'tasks.attachment.download',
      entity_type: 'task',
      entity_id: card.task.id,
      changes: { attachment_id: input.attachmentId },
      outcome: 'success',
      correlation_id: input.correlationId,
    }),
  );
}

async function download(
  deps: AttachmentDeps,
  exchange: Exchange,
  input: { card: Card; attachmentId: string },
) {
  const { request, reply } = exchange;
  const { card, attachmentId } = input;
  if (!deps.files)
    return sendProblem(request, reply, { status: 503, code: 'STORAGE_NOT_CONFIGURED' });
  const { rows } = await deps.pool.query<{
    object_key: string;
    file_name: string;
    scan_status: string;
  }>(
    'SELECT object_key, file_name, scan_status FROM task.attachment WHERE id = $1 AND task_id = $2',
    [attachmentId, card.task.id],
  );
  const found = rows[0];
  if (!found) return sendProblem(request, reply, { status: 404, code: 'NOT_FOUND' });
  if (!downloadable(found.scan_status, await readFilePolicy(deps.pool, card.access.tenantId))) {
    const code = found.scan_status === 'infected' ? 'FILE_INFECTED' : 'FILE_NOT_SCANNED';
    return sendProblem(request, reply, { status: 409, code });
  }
  const url = await deps.files.store.downloadUrl(found.object_key, {
    fileName: found.file_name,
    seconds: MAX_URL_SECONDS,
  });
  await auditDownload(deps, card, { attachmentId, correlationId: request.id });
  return { url, expires_at: new Date(Date.now() + MAX_URL_SECONDS * 1000).toISOString() };
}

function urlRoute(app: App, deps: AttachmentDeps) {
  const response = z.object({ url: z.url(), expires_at: z.string() });
  const schema = { tags: ['tasks'], params: urlParams, response: { 200: response } };
  const permission = 'tasks.task.view';
  const url = '/tasks/:id/attachments/:attachmentId/url';
  app.get(url, { config: { permission }, schema }, async (request, reply) => {
    const card = await cardOrDeny(deps, { request, reply }, { id: request.params.id, permission });
    if (!card) return reply;
    const attachmentId = request.params.attachmentId;
    return download(deps, { request, reply }, { card, attachmentId });
  });
}

/** Own child context: the raw-body parsers apply to the upload route only. */
export function attachmentRoutes(app: App, deps: AttachmentDeps) {
  return app.register(async (child) => {
    child.removeAllContentTypeParsers();
    child.addContentTypeParser(
      [...FILE_MEDIA_TYPES, 'application/octet-stream'],
      (_request, payload, done) => done(null, payload),
    );
    uploadRoute(child, deps);
    urlRoute(child, deps);
  });
}
