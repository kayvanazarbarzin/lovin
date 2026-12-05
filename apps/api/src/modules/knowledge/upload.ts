// Knowledge uploads: POST /knowledge/documents?title=… (new document) and
// POST /knowledge/documents/{id}/versions (new file for a document), raw file body with its media
// type as Content-Type. The tenant file policy sets the size limit and the antivirus; the accepted
// types are the knowledge formats. With antivirus on, a file is stored only after a clean scan.
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { Access } from '@lavin/authz';
import { scanBuffer, type ClamdConfig, type ObjectStore } from '@lavin/files';
import { readFilePolicy, type FilePolicy } from '@lavin/settings';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit, type AuditStore } from '../audit/index.ts';
import { mayAssign } from './access.ts';
import { knowledgeType, MEDIA_TYPES } from './formats.ts';
import type { Embed } from './ingest.ts';
import * as repo from './repo.ts';
import type { KnowledgeDocument, KnowledgeType, UploadQuery } from './schema.ts';

export interface KnowledgeFiles {
  store: ObjectStore;
  /** clamd address; null while no scanner is deployed (uploads refused when antivirus is on). */
  clamd: ClamdConfig | null;
}
export interface KnowledgeOptions {
  pool: Pool;
  audit: AuditStore;
  files: KnowledgeFiles | null;
  /** Query embedder (AI gateway) for `/knowledge/search`; null → 503 SEARCH_NOT_CONFIGURED. */
  embed?: Embed | null;
}
type Exchange = { request: FastifyRequest; reply: FastifyReply };
interface Received {
  body: Buffer;
  fileType: KnowledgeType;
}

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

async function scanned(files: KnowledgeFiles, policy: FilePolicy, body: Buffer) {
  if (policy.antivirus === 'off') return 'not_scanned' as const;
  if (!files.clamd) return 'unavailable' as const;
  const result = await scanBuffer(files.clamd, body);
  return result.status;
}

/** Reads and checks the body; null after a problem has been sent. */
async function receive(
  { request, reply }: Exchange,
  deps: { pool: Pool; files: KnowledgeFiles; tenantId: string },
): Promise<Received | null> {
  const { files } = deps;
  const policy = await readFilePolicy(deps.pool, deps.tenantId);
  const refuse = async (status: number, code: string) => {
    if (status === 413) reply.header('connection', 'close');
    await sendProblem(request, reply, { status, code });
    return null;
  };
  if (Number(request.headers['content-length'] ?? 0) > policy.maxBytes)
    return refuse(413, 'FILE_TOO_LARGE');
  const body = await readLimited(request.body as Readable, policy.maxBytes);
  if (!body) return refuse(413, 'FILE_TOO_LARGE');
  if (!body.length) return refuse(422, 'FILE_EMPTY');
  const fileType = knowledgeType(body, request.headers['content-type'] ?? '');
  if (!fileType) return refuse(415, 'FILE_TYPE_NOT_ALLOWED');
  const scan = await scanned(files, policy, body);
  if (scan === 'unavailable') return refuse(503, 'SCANNER_UNAVAILABLE');
  if (scan === 'infected') return refuse(422, 'FILE_INFECTED');
  return { body, fileType };
}

function audit(tx: PoolClient, request: FastifyRequest, row: KnowledgeDocument, action: string) {
  const access = request.access as Access;
  return writeAudit(tx, {
    tenant_id: access.tenantId,
    actor_type: 'user',
    actor_id: access.userId ?? '',
    action: `ai.knowledge.${action}`,
    entity_type: 'knowledge_document',
    entity_id: row.id,
    changes: { version: row.version, file_type: row.file_type, title: row.title },
    outcome: 'success',
    correlation_id: request.id,
  });
}

/** Stores the bytes, runs `record` in a transaction and removes the bytes again if it fails. */
async function store<T>(
  options: KnowledgeOptions & { files: KnowledgeFiles },
  file: Received & { tenantId: string },
  record: (tx: PoolClient, objectKey: string) => Promise<T>,
) {
  const objectKey = `${file.tenantId}/knowledge/${randomUUID()}`;
  await options.files.store.put(objectKey, file.body, MEDIA_TYPES[file.fileType]);
  try {
    return await transaction(options.pool, (tx) => record(tx, objectKey));
  } catch (error) {
    await options.files.store.remove(objectKey).catch(() => undefined);
    throw error;
  }
}

function aclProblem(query: UploadQuery) {
  if (query.acl_type === 'tenant') return query.acl_ids.length > 0;
  return query.acl_ids.length === 0;
}

const INGEST = 'ai.knowledge.ingest';
type Ready = { access: Access & { userId: string }; files: KnowledgeFiles };

/** Caller and storage for an upload; null after a refusal has been sent. */
async function ready(
  options: KnowledgeOptions,
  { request, reply }: Exchange,
): Promise<Ready | null> {
  const access = request.access;
  if (!access?.userId) {
    await sendDenied(options.audit, request, reply, { status: 403, action: INGEST });
    return null;
  }
  if (!options.files) {
    await sendProblem(request, reply, { status: 503, code: 'STORAGE_NOT_CONFIGURED' });
    return null;
  }
  return { access: { ...access, userId: access.userId }, files: options.files };
}

export async function uploadDocument(
  options: KnowledgeOptions,
  exchange: Exchange,
  query: UploadQuery,
) {
  const { request, reply } = exchange;
  const caller = await ready(options, exchange);
  if (!caller) return reply;
  const { access, files } = caller;
  if (aclProblem(query)) return sendProblem(request, reply, { status: 422, code: 'INVALID_ACL' });
  const acl = { type: query.acl_type, ids: query.acl_ids };
  if (!mayAssign(access, acl)) {
    const refusal = { status: 403 as const, action: INGEST, code: 'ACL_OUT_OF_SCOPE' };
    return sendDenied(options.audit, request, reply, refusal);
  }
  const { tenantId, userId } = access;
  const received = await receive(exchange, { pool: options.pool, files, tenantId });
  if (!received) return reply;
  const fields = { tenantId, userId, title: query.title, classification: query.classification };
  const row = await store(
    { ...options, files },
    { ...received, tenantId },
    async (tx, objectKey) => {
      const saved = await repo.insertDocument(tx, {
        ...fields,
        acl,
        objectKey,
        fileType: received.fileType,
      });
      await audit(tx, request, saved, 'ingest');
      return saved;
    },
  );
  return reply.code(201).send(row);
}

export async function uploadVersion(
  options: KnowledgeOptions,
  exchange: Exchange,
  target: { id: string; title?: string | undefined },
) {
  const { request, reply } = exchange;
  const caller = await ready(options, exchange);
  if (!caller) return reply;
  const { access, files } = caller;
  const lookup = { id: target.id, permission: INGEST };
  if (!(await repo.findDocument(options.pool, access, lookup)))
    return sendDenied(options.audit, request, reply, { status: 404, action: INGEST });
  const tenantId = access.tenantId;
  const received = await receive(exchange, { pool: options.pool, files, tenantId });
  if (!received) return reply;
  let previousKey: string | null = null;
  const row = await store(
    { ...options, files },
    { ...received, tenantId },
    async (tx, objectKey) => {
      const locked = await repo.findDocument(tx, access, { ...lookup, lock: true });
      if (!locked) throw new Error('knowledge document disappeared during upload');
      previousKey = locked.object_key;
      const saved = await repo.replaceFile(tx, target, { objectKey, fileType: received.fileType });
      await audit(tx, request, saved, 'version');
      return saved;
    },
  );
  if (previousKey) await files.store.remove(previousKey).catch(() => undefined);
  return reply.send(row);
}

export async function removeDocument(options: KnowledgeOptions, exchange: Exchange, id: string) {
  const { request, reply } = exchange;
  const access = request.access;
  const action = 'ai.knowledge.delete';
  if (!access?.userId) return sendDenied(options.audit, request, reply, { status: 403, action });
  const removed = await transaction(options.pool, async (tx) => {
    const row = await repo.findDocument(tx, access, { id, permission: action, lock: true });
    if (!row) return null;
    await repo.deleteDocument(tx, row.id);
    await audit(tx, request, row, 'delete');
    return row;
  });
  if (!removed) return sendDenied(options.audit, request, reply, { status: 404, action });
  if (removed.object_key && options.files)
    await options.files.store.remove(removed.object_key).catch(() => undefined);
  return reply.code(204).send(null);
}
