// Picks the provider and model for a purpose from the tenant's settings and writes the trace row
// (ADR-004 §8, AI-010). The remote provider is built per call, only after its gate passes.
import {
  isFeatureEnabled,
  readAiModels,
  readAiRemoteProvider,
  readIntegrationEndpoints,
  readSecret,
  type AiPurpose,
  type Kek,
} from '@lavin/settings';
import type pg from 'pg';
import { ollamaDriver } from './ollama-driver.ts';
import { openAiCompatibleDriver } from './openai-driver.ts';
import type { Provider, Usage } from './provider.ts';

export interface GatewayDeps {
  pool: pg.Pool;
  /** From OLLAMA_URL; the active `ai.ollama_url` wins (T-350). */
  ollama: Provider;
  /** Present when VLLM_URL is configured; the active `ai.vllm_url` wins (T-350). */
  vllm?: Provider;
  /** Needed only to read the remote provider's API key. */
  kek?: Kek;
}

// One driver per address an admin set (the Ollama driver keeps its model digests).
const drivers = new Map<string, Provider>();

/** The local engine at its active address, else the one from `.env`; null when neither is set. */
async function localProvider(deps: GatewayDeps, engine: 'ollama' | 'vllm') {
  const endpoints = await readIntegrationEndpoints(deps.pool);
  const url = engine === 'ollama' ? endpoints.ollamaUrl : endpoints.vllmUrl;
  if (!url) return (engine === 'ollama' ? deps.ollama : deps.vllm) ?? null;
  const id = `${engine} ${url}`;
  let driver = drivers.get(id);
  if (!driver) {
    driver =
      engine === 'ollama'
        ? ollamaDriver({ baseUrl: url })
        : openAiCompatibleDriver({ baseUrl: url, label: 'vllm' });
    drivers.set(id, driver);
  }
  return driver;
}

/** The local engines this installation uses (T-412): the Ollama one, and vLLM when configured.
 * Ready when every one answers within `timeoutMs`; the remote provider is not checked. */
export async function enginesReady(deps: GatewayDeps, timeoutMs = 3_000) {
  const engines = await Promise.all([localProvider(deps, 'ollama'), localProvider(deps, 'vllm')]);
  const checks = engines.flatMap((engine) => (engine ? [engine] : []));
  try {
    await Promise.all(checks.map((engine) => engine.ping(AbortSignal.timeout(timeoutMs))));
    return true;
  } catch {
    return false;
  }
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
  if (choice.provider === 'ollama' || choice.provider === 'vllm') {
    const provider = await localProvider(deps, choice.provider);
    if (!provider) return { ok: false, status: 503, code: 'PROVIDER_NOT_CONFIGURED' };
    return { ok: true, provider, model: choice.model };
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

export interface ActivePrompt {
  id: string;
  body: string;
  purpose: 'chat' | 'fast';
  params: { temperature?: number; max_tokens?: number };
}

/** The tenant's active version of a registered prompt (T-303; one active per key). */
export async function activePrompt(
  pool: pg.Pool,
  tenantId: string,
  key: string,
): Promise<ActivePrompt | undefined> {
  const { rows } = await pool.query<ActivePrompt>(
    `SELECT id, body, model_ref AS purpose, params FROM aiml.prompt_version
      WHERE tenant_id = $1 AND prompt_key = $2 AND status = 'active'`,
    [tenantId, key],
  );
  return rows[0];
}

/** A version of the tenant's prompt `key` that is not retired (EVAL tests drafts and candidates). */
export async function promptVersion(
  pool: pg.Pool,
  input: { tenantId: string; key: string; id: string },
): Promise<ActivePrompt | undefined> {
  const { rows } = await pool.query<ActivePrompt>(
    `SELECT id, body, model_ref AS purpose, params FROM aiml.prompt_version
      WHERE tenant_id = $1 AND prompt_key = $2 AND id = $3 AND status <> 'retired'`,
    [input.tenantId, input.key, input.id],
  );
  return rows[0];
}

export interface TraceEntry {
  tenantId: string;
  correlationId: string;
  usage: Usage;
  durationMs: number;
  promptVersionId?: string;
  /** Production calls (T-524): the prompt key, and the channel / team the caller answered for. */
  purpose?: string;
  production?: { channel: string; teamId?: string | undefined };
  rag?: {
    retrieval_ids: string[];
    citations: { chunk_id: string; document_id: string; doc_version: number }[];
    safety_flags: string[];
  };
}

export async function writeTrace(pool: pg.Pool, entry: TraceEntry): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO aiml.response_trace
       (tenant_id, correlation_id, model_version, input_tokens, output_tokens, duration_ms,
        prompt_version_id, retrieval_ids, citations, safety_flags, purpose, channel, team_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
    [
      entry.tenantId,
      entry.correlationId,
      entry.usage.modelVersion,
      entry.usage.inputTokens,
      entry.usage.outputTokens,
      Math.round(entry.durationMs),
      entry.promptVersionId ?? null,
      entry.rag?.retrieval_ids ?? [],
      JSON.stringify(entry.rag?.citations ?? []),
      entry.rag?.safety_flags ?? [],
      entry.purpose ?? null,
      entry.production?.channel ?? null,
      entry.production?.teamId ?? null,
    ],
  );
  const id = rows[0]?.id;
  if (!id) throw new Error('trace insert returned no row');
  return id;
}

export const PRODUCTION_EVAL_FEATURE = 'feature.eval.production';

/**
 * Keeps a production call's question and answer for the EVAL sampler (T-524) while
 * `feature.eval.production` is on. The text is not redacted here: the sampler reads each row once,
 * redacts what it samples and deletes every row it has read.
 */
export async function keepExchange(
  pool: pg.Pool,
  entry: { tenantId: string; traceId: string; question: string; answer: string },
) {
  if (!(await isFeatureEnabled(pool, entry.tenantId, PRODUCTION_EVAL_FEATURE))) return;
  await pool.query(
    `INSERT INTO aiml.trace_exchange (trace_id, tenant_id, question, answer)
     VALUES ($1, $2, $3, $4)`,
    [entry.traceId, entry.tenantId, entry.question, entry.answer],
  );
}
