// HTTP shapes of publications (T-324). The chat id follows the channel gateway's send request (a
// Bot API chat id, a public `@channel` name or a Rubika id); evidence is an https link and/or a
// file attached to the manual publish card.
import { botSendSchema } from '@lavin/channel-gateway';
import { z } from 'zod';
import type { PublicationRow } from './publications.ts';

const iso = z.iso.datetime();
/** A target's own publication time (T-324c). */
export const publishAtInput = z.iso.datetime({ offset: true });
const STATUSES = [
  'scheduled',
  'publishing',
  'published',
  'awaiting_manual',
  'failed',
  'cancelled',
] as const;

export const publicationCreate = z.strictObject({
  account_id: z.guid(),
  chat_id: botSendSchema.shape.chat_id,
  render_id: z.guid().optional(),
  publish_at: publishAtInput.optional(),
});
export const evidenceBody = z
  .strictObject({
    url: z
      .url({ protocol: /^https$/ })
      .max(2000)
      .optional(),
    attachment_id: z.guid().optional(),
  })
  .refine((body) => body.url !== undefined || body.attachment_id !== undefined, {
    message: 'url or attachment_id required',
  });
export const publicationParams = z.object({ id: z.guid() });

export const publicationView = z.object({
  id: z.guid(),
  review_id: z.guid(),
  draft_id: z.guid(),
  version_number: z.number().int(),
  account_id: z.guid(),
  provider: z.string(),
  chat_id: z.string(),
  render_id: z.guid().nullable(),
  /** Own time; null = the review's. It goes out at the later of both. */
  publish_at: iso.nullable(),
  status: z.enum(STATUSES),
  method: z.enum(['native', 'manual']).nullable(),
  provider_ref: z.string().nullable(),
  bundle: z
    .object({
      text: z.string(),
      render_id: z.guid().nullable(),
      files: z.array(z.object({ number: z.number().int(), media_type: z.string() })),
    })
    .nullable(),
  task_id: z.guid().nullable(),
  evidence: z
    .object({
      url: z.string().nullable(),
      attachment_id: z.guid().nullable(),
      by: z.guid(),
      at: iso,
    })
    .nullable(),
  error: z.string().nullable(),
  requested_by: z.guid(),
  version: z.number().int(),
  created_at: iso,
  updated_at: iso,
});
export const publicationList = z.object({ items: z.array(publicationView) });

export const toPublicationView = (row: PublicationRow): z.infer<typeof publicationView> => ({
  ...{ id: row.id, review_id: row.review_id, draft_id: row.draft_id },
  ...{ version_number: row.version_number, account_id: row.account_id, provider: row.provider },
  ...{ chat_id: row.chat_id, render_id: row.render_id, status: row.status, method: row.method },
  publish_at: row.publish_at?.toISOString() ?? null,
  ...{ provider_ref: row.provider_ref, bundle: row.bundle, task_id: row.task_id },
  evidence:
    row.evidence_at && row.evidence_by
      ? {
          url: row.evidence_url,
          attachment_id: row.evidence_attachment_id,
          by: row.evidence_by,
          at: row.evidence_at.toISOString(),
        }
      : null,
  ...{ error: row.error, requested_by: row.requested_by, version: Number(row.version) },
  created_at: row.created_at.toISOString(),
  updated_at: row.updated_at.toISOString(),
});
