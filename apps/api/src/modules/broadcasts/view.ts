// A broadcast as the API gives it (T-211). Since T-614 it names its message and its creator, so that
// the second person sees what they approve.
import { z } from 'zod';
import type { BroadcastRow } from './store.ts';

export const broadcastView = z.object({
  id: z.uuid(),
  account_id: z.uuid(),
  provider: z.string(),
  status: z.enum(['draft', 'approved']),
  contact_count: z.int(),
  segment_version_id: z.uuid().nullable(),
  version: z.int(),
  /** Recipients so far: `requested`, or the suppression reason → count. */
  recipients: z.record(z.string(), z.int()),
  /** Email only. */
  subject: z.string().nullable(),
  text: z.string(),
  created_by: z.uuid(),
  created_by_name: z.string().nullable(),
  created_at: z.iso.datetime(),
  approved_at: z.iso.datetime().nullable(),
});

export function toView(row: BroadcastRow): z.infer<typeof broadcastView> {
  const { id, account_id, provider, status, contact_count, segment_version_id, version } = row;
  const { recipients, subject, text, created_by, created_by_name, created_at, approved_at } = row;
  return {
    ...{ id, account_id, provider, status, contact_count, segment_version_id, version },
    ...{ recipients, subject, text, created_by, created_by_name },
    created_at: created_at.toISOString(),
    approved_at: approved_at?.toISOString() ?? null,
  };
}
