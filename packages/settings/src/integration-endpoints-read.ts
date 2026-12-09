// Reads the active channel/AI/meeting endpoints and the public base URL (T-350). All are global
// settings; callers fall back to their `.env` value for each slot that is null.
import { endpointUrl } from './file-endpoints.ts';
import {
  AI_GATEWAY_URL_KEY,
  BOT_API_URLS_KEY,
  botApiUrlsSchema,
  JITSI_KEY,
  jitsiSchema,
  OLLAMA_URL_KEY,
  VLLM_URL_KEY,
  type BotApiUrls,
} from './integration-endpoints.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

export const PUBLIC_BASE_URL_KEY = 'ops.public_base_url';
/** Matches no tenant, so only global (tenant-less) values are read. */
export const NO_TENANT = '00000000-0000-0000-0000-000000000000';
const KEYS = [
  BOT_API_URLS_KEY,
  AI_GATEWAY_URL_KEY,
  OLLAMA_URL_KEY,
  VLLM_URL_KEY,
  JITSI_KEY,
  PUBLIC_BASE_URL_KEY,
];

export interface IntegrationEndpoints {
  botApiUrls: BotApiUrls;
  aiGatewayUrl: string | null;
  ollamaUrl: string | null;
  vllmUrl: string | null;
  jitsi: { publicUrl: string; appId: string; domain: string } | null;
  /** Base of webhook URLs shown to admins and of unsubscribe links. */
  publicBaseUrl: string | null;
}

/** The active values; a slot is null (or a provider missing) while its setting is unset. */
export async function readIntegrationEndpoints(db: Database): Promise<IntegrationEndpoints> {
  const values = await activeValues(db, NO_TENANT, 'prod', KEYS);
  const value = (key: string) => values.get(key)?.value;
  const url = (key: string) => {
    const parsed = endpointUrl.safeParse(value(key));
    return parsed.success ? parsed.data : null;
  };
  const bots = botApiUrlsSchema.safeParse(value(BOT_API_URLS_KEY));
  const jitsi = jitsiSchema.safeParse(value(JITSI_KEY));
  return {
    botApiUrls: bots.success ? bots.data : {},
    aiGatewayUrl: url(AI_GATEWAY_URL_KEY),
    ollamaUrl: url(OLLAMA_URL_KEY),
    vllmUrl: url(VLLM_URL_KEY),
    jitsi: jitsi.success
      ? { publicUrl: jitsi.data.public_url, appId: jitsi.data.app_id, domain: jitsi.data.domain }
      : null,
    publicBaseUrl: url(PUBLIC_BASE_URL_KEY),
  };
}
