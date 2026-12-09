// Channel, AI and meeting endpoints (T-350): an admin sets them in the UI; the API, worker, channel
// gateway and AI gateway read the active value each time they use it and fall back to `.env` only
// while it is unset. All are critical (a second admin approves): they receive bot tokens, prompts
// and customer data, or sign meeting links. Each value passes the SSRF guard and a probe first.
// The public webhook base is `ops.public_base_url` (ops.ts), not a second setting.
import { z } from 'zod';
import type { SettingDefinition } from './definition.ts';
import { endpointUrl, FILE_ENDPOINT_DEFINITIONS, FILE_ENDPOINT_SCHEMAS } from './file-endpoints.ts';
import { IDENTITY_DEFINITIONS, IDENTITY_SCHEMAS } from './identity.ts';
import { TELEMETRY_ENDPOINT_KEY } from './ops.ts';

export const BOT_API_URLS_KEY = 'channels.bot_api_urls';
export const AI_GATEWAY_URL_KEY = 'ai.gateway_url';
export const OLLAMA_URL_KEY = 'ai.ollama_url';
export const VLLM_URL_KEY = 'ai.vllm_url';
export const JITSI_KEY = 'meet.jitsi';
/** Test hooks (apps/api `modules/settings/endpoint-tests.ts`). */
export const ENDPOINT_TESTS = {
  botApi: 'channels.bot_api_test',
  aiGateway: 'ai.gateway_test',
  ollama: 'ai.ollama_test',
  vllm: 'ai.vllm_test',
  jitsi: 'meet.jitsi_test',
} as const;

export const botApiUrlsSchema = z
  .strictObject({
    bale: endpointUrl.optional(),
    telegram: endpointUrl.optional(),
    rubika: endpointUrl.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'at least one provider');
export type BotApiUrls = z.infer<typeof botApiUrlsSchema>;

export const jitsiSchema = z.strictObject({
  /** Browser-facing Jitsi address; meeting links are `<public_url>/<room>?jwt=…`. */
  public_url: endpointUrl,
  /** JWT issuer the Jitsi server expects (its JWT_APP_ID); the secret is meet.jitsi_app_secret. */
  app_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  /** JWT subject: the Jitsi XMPP domain. */
  domain: z
    .string()
    .max(253)
    .regex(/^[A-Za-z0-9.-]+$/),
});
export type JitsiSetting = z.infer<typeof jitsiSchema>;

const shared = {
  scope: 'global',
  sensitivity: 'critical',
  requiresRestart: false,
  requiredPermission: 'admin.integrations.manage',
} as const;

const DEFINITIONS: readonly SettingDefinition[] = [
  {
    key: BOT_API_URLS_KEY,
    valueType: 'json',
    ...shared,
    testAction: ENDPOINT_TESTS.botApi,
    labelFa: 'نشانی Bot API پیام‌رسان‌ها (بله، تلگرام، روبیکا)',
  },
  {
    key: AI_GATEWAY_URL_KEY,
    valueType: 'url',
    ...shared,
    testAction: ENDPOINT_TESTS.aiGateway,
    labelFa: 'نشانی درگاه هوش مصنوعی',
  },
  {
    key: OLLAMA_URL_KEY,
    valueType: 'url',
    ...shared,
    testAction: ENDPOINT_TESTS.ollama,
    labelFa: 'نشانی Ollama',
  },
  {
    key: VLLM_URL_KEY,
    valueType: 'url',
    ...shared,
    testAction: ENDPOINT_TESTS.vllm,
    labelFa: 'نشانی vLLM (با /v1)',
  },
  {
    key: JITSI_KEY,
    valueType: 'json',
    ...shared,
    testAction: ENDPOINT_TESTS.jitsi,
    labelFa: 'جلسه‌های Jitsi (نشانی، شناسهٔ برنامه، دامنه)',
  },
];

/** Every service endpoint an admin sets (files T-349, channels/AI/meetings T-350, AD T-345). */
export const ENDPOINT_DEFINITIONS: readonly SettingDefinition[] = [
  ...FILE_ENDPOINT_DEFINITIONS,
  ...DEFINITIONS,
  ...IDENTITY_DEFINITIONS,
];

export const ENDPOINT_SCHEMAS: Record<string, z.ZodType> = {
  ...FILE_ENDPOINT_SCHEMAS,
  ...IDENTITY_SCHEMAS,
  [BOT_API_URLS_KEY]: botApiUrlsSchema,
  [AI_GATEWAY_URL_KEY]: endpointUrl,
  [OLLAMA_URL_KEY]: endpointUrl,
  [VLLM_URL_KEY]: endpointUrl,
  [JITSI_KEY]: jitsiSchema,
  [TELEMETRY_ENDPOINT_KEY]: endpointUrl,
};
