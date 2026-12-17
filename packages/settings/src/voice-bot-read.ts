// Reads the voice bot setting (kept apart from the schema: values.ts imports the catalog, which
// imports the schema).
import { VOICE_BOT_DEFAULT, VOICE_BOT_KEY, voiceBotSchema, type VoiceBotSetting } from './voice-bot.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

/** The active value, else the default (no bot minutes). */
export async function readVoiceBot(db: Database, tenantId: string): Promise<VoiceBotSetting> {
  const values = await activeValues(db, tenantId, 'prod', [VOICE_BOT_KEY]);
  const parsed = voiceBotSchema.safeParse(values.get(VOICE_BOT_KEY)?.value);
  return parsed.success ? parsed.data : VOICE_BOT_DEFAULT;
}
