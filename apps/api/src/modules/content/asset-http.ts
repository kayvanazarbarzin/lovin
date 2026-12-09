// Shared by the content routes (T-313/T-314): dependencies, the acting user and the asset reply.
import type { AiGateway } from '../ai/index.ts';
import type { Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type { AuditStore } from '../audit/index.ts';
import type { BpmEngine } from '../tasks/index.ts';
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
  /** Workflow engine for schedule moves from the calendar (T-323); without it they answer 503. */
  engine?: BpmEngine | null | undefined;
  /**
   * Whether the caller may see a campaign (marketing, wired by the composition root so content does
   * not import marketing); without it batch drafts for a campaign answer 503.
   */
  campaigns?: CampaignCheck | null | undefined;
  /** AI gateway for generated ideas and variants (T-318); without it they answer 503. */
  gateway?: AiGateway | null | undefined;
}

export type CampaignCheck = (db: Queryable, access: Access, campaignId: string) => Promise<boolean>;

export function assetActor(request: FastifyRequest): Actor | null {
  const access = request.access;
  return access?.userId ? { access, actorId: access.userId, correlationId: request.id } : null;
}

export const sendAsset = (reply: FastifyReply, row: AssetRow, status = 200) =>
  reply.code(status).header('etag', `"${row.version}"`).send(toAssetView(row));
