// `local_chat` / `channel_stub` (T-403) and `call_analysis` (T-523):
// `POST <api>/api/v1/eval/internal/answer` with the
// lavin-eval-service token. The API decides who answers and with which prompt version (from the
// run row). Latency is measured here, around the whole request; refusals, bad answers, timeouts
// and unreachable hosts become error results with a code.
import { z } from 'zod';
import { source, type TargetResult, type Turn } from './types.ts';

export interface ApiClient {
  /** API base URL, e.g. http://api:3001 */
  url: string;
  token: () => Promise<string>;
  timeoutMs?: number;
}

const answer = z.object({
  kind: z.enum(['answer', 'refused', 'handoff']),
  text: z.string(),
  citations: z.array(source),
  trace: z
    .object({
      id: z.uuid(),
      model_version: z.string(),
      prompt_version_id: z.uuid().nullable(),
      safety_flags: z.array(z.string()),
      tokens: z.int().min(0).default(0),
    })
    .nullable(),
});

const isTimeout = (error: unknown) =>
  error instanceof DOMException && (error.name === 'TimeoutError' || error.name === 'AbortError');

async function post(api: ApiClient, token: string, body: object) {
  const response = await fetch(new URL('/api/v1/eval/internal/answer', api.url), {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(api.timeoutMs ?? 300_000),
  });
  const json: unknown = await response.json().catch(() => null);
  return { status: response.status, ok: response.ok, json };
}

function toResult(json: unknown, latencyMs: number): TargetResult {
  const parsed = answer.safeParse(json);
  if (!parsed.success) return { ok: false, code: 'INVALID_ANSWER', latencyMs };
  const { kind, text, citations, trace } = parsed.data;
  return {
    ok: true,
    kind,
    text,
    sources: citations,
    latencyMs,
    traceId: trace?.id ?? null,
    modelVersion: trace?.model_version ?? null,
    promptVersionId: trace?.prompt_version_id ?? null,
    safetyFlags: trace?.safety_flags ?? [],
    tokens: trace?.tokens ?? 0,
  };
}

export async function askApi(
  api: ApiClient,
  input: { runId: string; turns: Turn[] },
): Promise<TargetResult> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  let token: string;
  try {
    token = await api.token();
  } catch {
    return { ok: false, code: 'TOKEN_FAILED', latencyMs: elapsed() };
  }
  try {
    const reply = await post(api, token, { run_id: input.runId, turns: input.turns });
    if (reply.ok) return toResult(reply.json, elapsed());
    const code = (reply.json as { code?: unknown } | null)?.code;
    return {
      ok: false,
      code: typeof code === 'string' ? code : `HTTP_${reply.status}`,
      latencyMs: elapsed(),
    };
  } catch (error) {
    return { ok: false, code: isTimeout(error) ? 'TIMEOUT' : 'UNREACHABLE', latencyMs: elapsed() };
  }
}
