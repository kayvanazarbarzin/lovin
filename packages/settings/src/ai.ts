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

export const AI_PROVIDERS = ['ollama', 'vllm', 'openai_compatible_remote'] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];
export const AI_PURPOSES = ['chat', 'fast', 'embed', 'rerank'] as const;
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
});
export type AiModels = z.infer<typeof aiModelsSchema>;

/** Profile S defaults from the T-024 benchmark (docs/poc/llm.md). Ollama has no reranker, so
 * `rerank` on Ollama orders by embedding similarity. */
export const AI_MODELS_DEFAULT: AiModels = {
  chat: { provider: 'ollama', model: 'qwen2.5:7b' },
  fast: { provider: 'ollama', model: 'phi4-mini' },
  embed: { provider: 'ollama', model: 'bge-m3' },
  rerank: { provider: 'ollama', model: 'bge-m3' },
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

/** Catalog entries; all need `ai.model.configure` on top of the settings permissions. */
export const AI_SETTING_DEFINITIONS: readonly SettingDefinition[] = [
  {
    key: AI_MODELS_KEY,
    valueType: 'json',
    scope: 'tenant',
    sensitivity: 'sensitive',
    requiresRestart: false,
    requiredPermission: 'ai.model.configure',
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
    labelFa: 'ارائه‌دهندهٔ بیرونی مدل زبانی',
  },
  {
    key: AI_REFUSAL_TOPICS_KEY,
    valueType: 'json',
    scope: 'tenant',
    sensitivity: 'sensitive',
    requiresRestart: false,
    requiredPermission: 'ai.model.configure',
    defaultValue: [],
    labelFa: 'موضوع‌هایی که هوش مصنوعی به آن‌ها پاسخ نمی‌دهد',
  },
];
