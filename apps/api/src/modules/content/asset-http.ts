// Shared by the content routes (T-313/T-314): dependencies, the acting user and the asset reply.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type { AuditStore } from '../audit/index.ts';
import { toAssetView } from './asset-schema.ts';
import type { ContentFiles } from './asset-upload.ts';
import type { Actor, AssetRow } from './assets.ts';
import type { Embed } from './idea-checks.ts';

export interface ContentDeps {
  pool: Pool;
  audit: AuditStore;
  files?: ContentFiles | null | undefined;
  /** AI gateway embedder for idea duplicates by meaning; without it only text similarity. */
  embed?: Embed | null | undefined;
}

export function assetActor(request: FastifyRequest): Actor | null {
  const access = request.access;
  return access?.userId ? { access, actorId: access.userId, correlationId: request.id } : null;
}

export const sendAsset = (reply: FastifyReply, row: AssetRow, status = 200) =>
  reply.code(status).header('etag', `"${row.version}"`).send(toAssetView(row));
