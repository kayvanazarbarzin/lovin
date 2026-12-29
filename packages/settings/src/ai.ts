// AI gateway settings (T-302, ADR-004 §1–2). `ai.models` picks a provider and model per purpose;
// `ai.remote_provider` is the only way to send data to an outside LLM API: critical (second
// approver) and refused unless an admin also recorded the DLP review.
import { z } from 'zod';
import type { SettingDefinition } from './definition.ts';

export const AI_MODELS_KEY = 'ai.models';
export const AI_REMOTE_PROVIDER_KEY = 'ai.remote_provider';
/** Policy refusal list (T-307): a question containing one of these phrases is refused, and an
 * answer sentence containing one is dropped. Matched after Persian normalization, case-insensitive. */
export const AI_REFUSAL_TOPICS_KEY = 'ai.refusal_topics';
export const aiRefusalTopicsSchema = z.array(z.string().trim().min(2).max(200)).max(200);
/** Speech-to-text budget (T-517): audio minutes per Jalali month; 0 (the default) refuses STT. */
export const AI_STT_MINUTES_KEY = 'ai.stt_minutes_per_month';
export const aiSttMinutesSchema = z.int().min(0).max(1_000_000);

export const AI_PROVIDERS = ['ollama', 'vllm', 'openai_compatible_remote'] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];
export const AI_PURPOSES = ['chat', 'fast', 'embed', 'rerank', 'judge'] as const;
export type AiPurpose = (typeof AI_PURPOSES)[number];

const modelChoice = z.strictObject({
  provider: z.enum(AI_PROVIDERS),
  model: z.string().min(1).max(200),
});
export type AiModelChoice = z.infer<typeof modelChoice>;

export const aiModelsSchema = z.strictObject({
  chat: modelChoice,
  fast: modelChoice,
  embed: modelChoice,
  rerank: modelChoice,
  /** EVAL judges (ADR-009 §4), picked by the system admin; absent → the chat model. Optional so
   * values saved before T-404 stay valid. */
  judge: modelChoice.optional(),
});
export type AiModels = z.infer<typeof aiModelsSchema>;
/** Every purpose resolved (`judge` falls back to `chat`). */
export type ResolvedAiModels = { [P in keyof AiModels]-?: NonNullable<AiModels[P]> };

/** Profile S defaults from the T-024 benchmark (docs/poc/llm.md). Ollama has no reranker, so
 * `rerank` on Ollama orders by embedding similarity. */
export const AI_MODELS_DEFAULT: AiModels = {
  chat: { provider: 'ollama', model: 'qwen2.5:7b' },
  fast: { provider: 'ollama', model: 'phi4-mini' },
  embed: { provider: 'ollama', model: 'bge-m3' },
  rerank: { provider: 'ollama', model: 'bge-m3' },
  judge: { provider: 'ollama', model: 'qwen2.5:7b' },
};

export const aiRemoteProviderSchema = z
  .strictObject({
    enabled: z.boolean(),
    /** An admin confirmed the DLP review: which data classes may leave the network. */
    dlp_approved: z.boolean(),
    // A cloud endpoint, so TLS only; the URL itself needs the same two-person approval.
    base_url: z.url({ protocol: /^https$/ }).max(2000),
    /** Name of the `conf.secret_ref` holding the API key, if the endpoint needs one. */
    api_key_secret: z.string().max(128).optional(),
  })
  .refine((value) => !value.enabled || value.dlp_approved, {
    message: 'enabling the remote provider needs dlp_approved',
  });
export type AiRemoteProvider = z.infer<typeof aiRemoteProviderSchema>;

/** AI first responder in channel conversations (T-309, AI-008). Off for every channel account until
 * the account is listed; a listed account's conversations are handed to `handoff_team_id` (or left
 * unassigned in the queue). Keywords are matched after Persian normalization, case-insensitive. */
export const AI_FIRST_RESPONDER_KEY = 'ai.first_responder';
const phrases = z.array(z.string().trim().min(2).max(100)).max(50);
export const aiFirstResponderSchema = z.strictObject({
  accounts: z.record(z.guid(), z.strictObject({ handoff_team_id: z.guid().nullable() })),
  /** The customer asks for a person: hand off. */
  handoff_keywords: phrases,
  /** The customer refuses the AI: stored per contact, then hand off (now and next time). */
  opt_out_keywords: phrases,
});
export type AiFirstResponder = z.infer<typeof aiFirstResponderSchema>;
export const AI_FIRST_RESPONDER_DEFAULT: AiFirstResponder = {
  accounts: {},
  handoff_keywords: ['اپراتور', 'کارشناس', 'operator'],
  opt_out_keywords: ['بدون هوش مصنوعی', 'ربات نمی‌خواهم'],
};

/** Catalog entries; `ai.model.configure` alone changes them, so the AI admin needs no right to the
 * other settings (T-628). */
export const AI_SETTING_DEFINITIONS: readonly SettingDefinition[] = [
  {
    key: AI_MODELS_KEY,
    valueType: 'json',
    scope: 'tenant',
    sensitivity: 'sensitive',
    requiresRestart: false,
    requiredPermission: 'ai.model.configure',
    ownPermissionSuffices: true,
    defaultValue: AI_MODELS_DEFAULT,
    labelFa: 'مدل هوش مصنوعی هر کاربرد',
  },
  {
    key: AI_REMOTE_PROVIDER_KEY,
    valueType: 'json',
    scope: 'tenant',
    sensitivity: 'critical',
    requiresRestart: false,
    requiredPermission: 'ai.model.configure',
    ownPermissionSuffices: true,
    labelFa: 'ارائه‌دهندهٔ بیرونی مدل زبانی',
  },
  {
    key: AI_REFUSAL_TOPICS_KEY,
    valueType: 'json',
    scope: 'tenant',
    sensitivity: 'sensitive',
    requiresRestart: false,
    requiredPermission: 'ai.model.configure',
    ownPermissionSuffices: true,
    defaultValue: [],
    labelFa: 'موضوع‌هایی که هوش مصنوعی به آن‌ها پاسخ نمی‌دهد',
  },
  {
    key: AI_FIRST_RESPONDER_KEY,
    valueType: 'json',
    scope: 'tenant',
    sensitivity: 'sensitive',
    requiresRestart: false,
    requiredPermission: 'ai.model.configure',
    ownPermissionSuffices: true,
    defaultValue: AI_FIRST_RESPONDER_DEFAULT,
    labelFa: 'پاسخ‌گوی نخست هوش مصنوعی در کانال‌ها',
  },
  {
    key: AI_STT_MINUTES_KEY,
    valueType: 'int',
    scope: 'tenant',
    sensitivity: 'sensitive',
    requiresRestart: false,
    requiredPermission: 'ai.model.configure',
    ownPermissionSuffices: true,
    defaultValue: 0,
    labelFa: 'سقف دقیقه‌های تبدیل گفتار به متن در ماه',
  },
];
