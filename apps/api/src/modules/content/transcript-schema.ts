// HTTP shapes of transcripts (T-518): the detail carries the current version's segments and whether
// a person reviewed it (`reviewed` = its origin is not `ai`); the ETag is the transcript's version.
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  isReviewed,
  LANGUAGES,
  segmentsInput,
  type TranscriptRow,
  type TranscriptSummaryRow,
} from './transcripts.ts';

const iso = z.iso.datetime();
export const transcriptParams = z.object({ id: z.guid() });
export const transcriptCreate = z.strictObject({
  language: z.enum(LANGUAGES).default('fa'),
  segments: segmentsInput,
});
export const transcriptSave = z.strictObject({ segments: segmentsInput });

export const transcriptSummary = z.object({
  id: z.guid(),
  asset_id: z.guid(),
  language: z.string(),
  source_id: z.guid().nullable(),
  media_job_id: z.guid().nullable(),
  current_version: z.int(),
  version: z.int(),
  origin: z.enum(['stt', 'person', 'ai']),
  reviewed: z.boolean(),
  ai: z.record(z.string(), z.unknown()).nullable(),
  segment_count: z.int(),
  created_by: z.guid(),
  created_at: iso,
  updated_at: iso,
});
export const transcriptDetail = transcriptSummary.extend({
  segments: z.array(
    z.object({
      start: z.number(),
      end: z.number(),
      text: z.string(),
      confidence: z.number().optional(),
    }),
  ),
});

export const toSummary = (row: TranscriptSummaryRow) => ({
  id: row.id,
  asset_id: row.asset_id,
  language: row.language,
  source_id: row.source_id,
  media_job_id: row.media_job_id,
  current_version: row.current_version,
  version: row.version,
  origin: row.origin,
  reviewed: isReviewed(row),
  ai: row.ai,
  segment_count: row.segment_count,
  created_by: row.created_by,
  created_at: row.created_at.toISOString(),
  updated_at: row.updated_at.toISOString(),
});

export const sendTranscript = (reply: FastifyReply, row: TranscriptRow, status = 200) =>
  reply
    .code(status)
    .header('etag', `"${row.version}"`)
    .send({ ...toSummary(row), segments: row.segments });
