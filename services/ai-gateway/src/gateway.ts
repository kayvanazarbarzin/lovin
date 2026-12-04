// Picks the provider and model for a purpose from the tenant's settings and writes the trace row
// (ADR-004 §8, AI-010). The remote provider is built per call, only after its gate passes.
import {
  readAiModels,
  readAiRemoteProvider,
  readSecret,
  type AiPurpose,
  type Kek,
} from '@lavin/settings';
import type pg from 'pg';
import { openAiCompatibleDriver } from './openai-driver.ts';
import type { Provider, Usage } from './provider.ts';

export interface GatewayDeps {
  pool: pg.Pool;
  ollama: Provider;
  /** Present when VLLM_URL is configured. */
  vllm?: Provider;
  /** Needed only to read the remote provider's API key. */
  kek?: Kek;
}

export type Resolution =
  | { ok: true; provider: Provider; model: string }
  | { ok: false; status: 403 | 503; code: string; reason?: string };

export async function resolveModel(
  deps: GatewayDeps,
  tenantId: string,
  purpose: AiPurpose,
): Promise<Resolution> {
  const choice = (await readAiModels(deps.pool, tenantId))[purpose];
  if (choice.provider === 'ollama') return { ok: true, provider: deps.ollama, model: choice.model };
  if (choice.provider === 'vllm') {
    if (!deps.vllm) return { ok: false, status: 503, code: 'PROVIDER_NOT_CONFIGURED' };
    return { ok: true, provider: deps.vllm, model: choice.model };
  }
  const remote = await readAiRemoteProvider(deps.pool, tenantId);
  if (!remote.usable) {
    return { ok: false, status: 403, code: 'REMOTE_PROVIDER_REFUSED', reason: remote.reason };
  }
  let apiKey: string | undefined;
  if (remote.config.api_key_secret) {
    if (!deps.kek) return { ok: false, status: 503, code: 'PROVIDER_NOT_CONFIGURED' };
    const address = { tenantId, name: remote.config.api_key_secret };
    apiKey = (await readSecret(deps.pool, deps.kek, address)) ?? undefined;
    if (!apiKey) return { ok: false, status: 503, code: 'PROVIDER_NOT_CONFIGURED' };
  }
  const provider = openAiCompatibleDriver({
    baseUrl: remote.config.base_url,
    label: 'remote',
    apiKey,
  });
  return { ok: true, provider, model: choice.model };
}

export interface TraceEntry {
  tenantId: string;
  correlationId: string;
  usage: Usage;
  durationMs: number;
}

export async function writeTrace(pool: pg.Pool, entry: TraceEntry): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO aiml.response_trace
       (tenant_id, correlation_id, model_version, input_tokens, output_tokens, duration_ms)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [
      entry.tenantId,
      entry.correlationId,
      entry.usage.modelVersion,
      entry.usage.inputTokens,
      entry.usage.outputTokens,
      Math.round(entry.durationMs),
    ],
  );
  const id = rows[0]?.id;
  if (!id) throw new Error('trace insert returned no row');
  return id;
}
