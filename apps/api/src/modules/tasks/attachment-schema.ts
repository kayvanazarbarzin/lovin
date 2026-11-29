import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { taskParams } from './schema.ts';

export type App = Parameters<FastifyPluginAsyncZod>[0];

export const attachment = z.object({
  id: z.guid(),
  file_name: z.string(),
  file_type: z.string(),
  size_bytes: z.int(),
  /** not_scanned (antivirus off) | pending (scan to come) | clean | infected (no download). */
  scan_status: z.enum(['not_scanned', 'pending', 'clean', 'infected']),
  uploaded_by: z.guid(),
  created_at: z.string(),
});

export const ATTACHMENT_COLUMNS = `id, file_name, file_type, size_bytes::int AS size_bytes, scan_status,
  uploaded_by, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at`;

export const uploadQuery = z.object({ file_name: z.string().trim().min(1).max(200) });
export const urlParams = taskParams.extend({ attachmentId: z.guid() });
