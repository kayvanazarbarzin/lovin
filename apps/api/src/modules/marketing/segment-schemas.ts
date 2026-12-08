// Zod shapes of /marketing/segments (T-322). Rules are validated by `definitionSchema`
// (segment-rules.ts); responses describe them loosely because a rule's shape depends on its kind.
import { normalizePersian } from '@lavin/i18n';
import { z } from 'zod';
import { definitionSchema, SEGMENT_CHANNELS } from './segment-rules.ts';
import type { SegmentRow, VersionRow } from './segments.ts';

const name = z.string().trim().min(1).max(200).transform(normalizePersian);
const channel = z.enum(SEGMENT_CHANNELS);

export const segmentCreate = z.strictObject({
  business_unit_id: z.guid(),
  team_id: z.guid().nullable().default(null),
  name,
  channel,
  definition: definitionSchema,
});
export const segmentPatch = z
  .strictObject({
    name: name.optional(),
    team_id: z.guid().nullable().optional(),
    channel: channel.optional(),
    definition: definitionSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'empty patch');
export const previewBody = z.strictObject({ channel, definition: definitionSchema });
export const previewQuery = z.object({ version: z.coerce.number().int().min(1).optional() });

const iso = z.iso.datetime();
const definitionView = z.object({
  match: z.enum(['all', 'any']),
  rules: z.array(z.record(z.string(), z.unknown())),
});
export const versionView = z.object({
  id: z.guid(),
  number: z.int(),
  channel: z.string(),
  definition: definitionView,
  created_by: z.guid(),
  created_at: iso,
});
export const segmentView = z.object({
  id: z.guid(),
  business_unit_id: z.guid(),
  team_id: z.guid().nullable(),
  owner_id: z.guid(),
  name: z.string(),
  current_version: z.int(),
  /** The current version, to target from a broadcast or touchpoint. */
  segment_version_id: z.guid(),
  channel: z.string(),
  definition: definitionView,
  version: z.int(),
  created_at: iso,
  updated_at: iso,
});
export const segmentDetail = segmentView.extend({ versions: z.array(versionView) });

const count = z.int().min(0);
export const previewView = z.object({
  /** Contacts the rules match in the caller's contact scope. */
  matched: count,
  /** Of those, the ones a broadcast on the channel would send to now. */
  allowed: count,
  suppressed: z.object({
    no_consent: count,
    opted_out: count,
    no_address: count,
    frequency_cap: count,
  }),
  /** Allowed contacts; phone/email only where the caller may export contacts. */
  sample: z.array(
    z.object({
      id: z.guid(),
      crm_ref: z.string(),
      name: z.string().optional(),
      phone: z.string().optional(),
      email: z.string().optional(),
    }),
  ),
});

export const toSegmentView = (row: SegmentRow) => ({
  id: row.id,
  business_unit_id: row.business_unit_id,
  team_id: row.team_id,
  owner_id: row.owner_id,
  name: row.name,
  current_version: row.current_version,
  segment_version_id: row.version_id,
  channel: row.channel,
  definition: row.definition,
  version: Number(row.version),
  created_at: row.created_at.toISOString(),
  updated_at: row.updated_at.toISOString(),
});
export const toVersionView = (row: VersionRow) => ({
  ...row,
  created_at: row.created_at.toISOString(),
});
