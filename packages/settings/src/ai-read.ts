// Reads the AI gateway settings (kept apart from the schema: values.ts imports the catalog, which
// imports the schema).
import {
  AI_FIRST_RESPONDER_DEFAULT,
  AI_FIRST_RESPONDER_KEY,
  aiFirstResponderSchema,
  AI_MODELS_DEFAULT,
  AI_MODELS_KEY,
  AI_REFUSAL_TOPICS_KEY,
  AI_REMOTE_PROVIDER_KEY,
  AI_STT_MINUTES_KEY,
  aiModelsSchema,
  aiRefusalTopicsSchema,
  aiRemoteProviderSchema,
  aiSttMinutesSchema,
  type AiFirstResponder,
  type AiRemoteProvider,
  type ResolvedAiModels,
} from './ai.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

/** The active model choice per purpose, else the profile S defaults; no judge model → chat's. */
export async function readAiModels(db: Database, tenantId: string): Promise<ResolvedAiModels> {
  const values = await activeValues(db, tenantId, 'prod', [AI_MODELS_KEY]);
  const parsed = aiModelsSchema.safeParse(values.get(AI_MODELS_KEY)?.value);
  const models = parsed.success ? parsed.data : AI_MODELS_DEFAULT;
  return { ...models, judge: models.judge ?? models.chat };
}

export type RemoteProviderState =
  | { usable: true; config: AiRemoteProvider }
  | { usable: false; reason: 'not_configured' | 'disabled' | 'dlp_missing' | 'not_approved' };

/** The remote provider may be used only when its active value is enabled, DLP-reviewed and was
 * approved by someone other than its author (ADR-004 §1). Checked again here, not only at
 * approval time, so a value written past the settings API still cannot open the door. */
export async function readAiRemoteProvider(
  db: Database,
  tenantId: string,
): Promise<RemoteProviderState> {
  const { rows } = await db.query<{ value: unknown; actor_id: string; approved_by: string | null }>(
    `SELECT value, actor_id, approved_by FROM conf.value
      WHERE key = $1 AND (tenant_id = $2 OR tenant_id IS NULL) AND scope_id IS NULL
        AND environment = 'prod' AND status = 'active'
      ORDER BY tenant_id NULLS LAST LIMIT 1`,
    [AI_REMOTE_PROVIDER_KEY, tenantId],
  );
  const row = rows[0];
  const parsed = aiRemoteProviderSchema.safeParse(row?.value);
  if (!row || !parsed.success) return { usable: false, reason: 'not_configured' };
  if (!parsed.data.enabled) return { usable: false, reason: 'disabled' };
  if (!parsed.data.dlp_approved) return { usable: false, reason: 'dlp_missing' };
  if (!row.approved_by || row.approved_by === row.actor_id) {
    return { usable: false, reason: 'not_approved' };
  }
  return { usable: true, config: parsed.data };
}

/** The tenant's policy refusal phrases (`ai.refusal_topics`), else none. */
export async function readAiRefusalTopics(db: Database, tenantId: string): Promise<string[]> {
  const values = await activeValues(db, tenantId, 'prod', [AI_REFUSAL_TOPICS_KEY]);
  const parsed = aiRefusalTopicsSchema.safeParse(values.get(AI_REFUSAL_TOPICS_KEY)?.value);
  return parsed.success ? parsed.data : [];
}

/** The AI first responder setting (`ai.first_responder`), else the default (off everywhere). */
export async function readAiFirstResponder(
  db: Database,
  tenantId: string,
): Promise<AiFirstResponder> {
  const values = await activeValues(db, tenantId, 'prod', [AI_FIRST_RESPONDER_KEY]);
  const parsed = aiFirstResponderSchema.safeParse(values.get(AI_FIRST_RESPONDER_KEY)?.value);
  return parsed.success ? parsed.data : AI_FIRST_RESPONDER_DEFAULT;
}

/** The tenant's speech-to-text budget in audio minutes per Jalali month (`ai.stt_minutes_per_month`),
 * else 0: no budget, so the AI gateway refuses transcription. */
export async function readSttMinutes(db: Database, tenantId: string): Promise<number> {
  const values = await activeValues(db, tenantId, 'prod', [AI_STT_MINUTES_KEY]);
  const parsed = aiSttMinutesSchema.safeParse(values.get(AI_STT_MINUTES_KEY)?.value);
  return parsed.success ? parsed.data : 0;
}
