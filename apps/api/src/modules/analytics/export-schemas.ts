// Request and response shapes of the export API (T-331).
import { z } from 'zod';
import { REPORTS } from './export-sheet.ts';
import type { ExportRow } from './exports.ts';
import { filterFields, periodError, periodValid } from './filters.ts';

export const exportRequest = filterFields
  .extend({
    report: z.enum(REPORTS),
    status: z
      .string()
      .regex(/^[a-z_]{1,40}$/u)
      .optional(),
    outcome: z.enum(['open', 'won', 'lost']).optional(),
    owner_id: z.guid().optional(),
  })
  .refine(periodValid, periodError());

export const exportView = z.object({
  id: z.guid(),
  report: z.enum(REPORTS),
  status: z.enum(['queued', 'running', 'done', 'failed', 'expired']),
  error: z.enum(['EXPORT_FORBIDDEN', 'EXPORT_FAILED']).nullable(),
  row_count: z.int().nullable(),
  truncated: z.boolean(),
  created_at: z.iso.datetime(),
  expires_at: z.iso.datetime().nullable(),
});

export const toExportView = (row: ExportRow): z.infer<typeof exportView> => ({
  id: row.id,
  report: row.report,
  status: row.status,
  error: row.error,
  row_count: row.row_count,
  truncated: row.truncated,
  created_at: row.created_at.toISOString(),
  expires_at: row.expires_at?.toISOString() ?? null,
});
