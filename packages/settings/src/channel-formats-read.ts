// Reads the tenant's channel formats (kept apart from the schema: values.ts imports the catalog,
// which imports the schema).
import {
  CHANNEL_FORMATS_DEFAULT,
  CHANNEL_FORMATS_KEY,
  channelFormatsSchema,
} from './channel-formats.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

/** The active formats, else the defaults. */
export async function readChannelFormats(db: Database, tenantId: string) {
  const values = await activeValues(db, tenantId, 'prod', [CHANNEL_FORMATS_KEY]);
  const parsed = channelFormatsSchema.safeParse(values.get(CHANNEL_FORMATS_KEY)?.value);
  return parsed.success ? parsed.data : CHANNEL_FORMATS_DEFAULT;
}
