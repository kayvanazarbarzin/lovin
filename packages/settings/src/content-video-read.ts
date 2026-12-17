// Reads the tenant's video production limits (kept apart from the schema: values.ts imports the
// catalog, which imports the schema).
import {
  CONTENT_VIDEO_LIMITS_DEFAULT,
  CONTENT_VIDEO_LIMITS_KEY,
  contentVideoLimitsSchema,
  type ContentVideoLimits,
} from './content-video.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

/** The active limits, else the defaults (no render minutes). */
export async function readContentVideoLimits(
  db: Database,
  tenantId: string,
): Promise<ContentVideoLimits> {
  const values = await activeValues(db, tenantId, 'prod', [CONTENT_VIDEO_LIMITS_KEY]);
  const parsed = contentVideoLimitsSchema.safeParse(values.get(CONTENT_VIDEO_LIMITS_KEY)?.value);
  return parsed.success ? parsed.data : CONTENT_VIDEO_LIMITS_DEFAULT;
}
