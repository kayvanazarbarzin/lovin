// OpenAI-compatible driver: vLLM (profile M/L, `/v1` on the internal network) and the optional
// remote provider. Chat streams SSE with usage in the last chunk; rerank uses the `/v1/rerank`
// shape vLLM serves for cross-encoder models.
import {
  lines,
  postJson,
  UpstreamError,
  type ChatEvent,
  type ChatInput,
  type Provider,
} from './provider.ts';

interface Endpoint {
  /** Base URL including `/v1`. */
  baseUrl: string;
  /** Label in the trace's model version: `vllm` or `remote`. */
  label: string;
  apiKey?: string | undefined;
}

interface StreamChunk {
  model?: string;
  system_fingerprint?: string | null;
  choices?: { delta?: { content?: string | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
}

export function openAiCompatibleDriver(endpoint: Endpoint): Provider {
  const base = endpoint.baseUrl.replace(/\/$/, '');
  const post = (path: string, body: unknown, signal: AbortSignal) =>
    postJson(base + path, body, { signal, apiKey: endpoint.apiKey });
  const versionOf = (model: string, fingerprint?: string | null) =>
    `${endpoint.label}:${model}${fingerprint ? '@' + fingerprint : ''}`;

  return {
    async ping(signal) {
      const headers = endpoint.apiKey ? { authorization: `Bearer ${endpoint.apiKey}` } : undefined;
      const response = await fetch(base + '/models', { signal, ...(headers ? { headers } : {}) });
      if (!response.ok) throw new UpstreamError('/models', response.status);
    },
    chat: (input) => chatStream(input, post, versionOf),
    embed: (input) => embedTexts(input, post, versionOf),
    async rerank(input) {
      const request = { model: input.model, query: input.query, documents: input.documents };
      const response = await post('/rerank', request, input.signal);
      const body = (await response.json()) as RerankList;
      const scores = input.documents.map(() => 0);
      for (const result of body.results ?? []) scores[result.index] = result.relevance_score;
      const usage = {
        modelVersion: versionOf(body.model ?? input.model),
        inputTokens: body.usage?.total_tokens ?? null,
        outputTokens: null,
      };
      return { scores, usage };
    },
  };
}

type Post = (path: string, body: unknown, signal: AbortSignal) => Promise<Response>;
type VersionOf = (model: string, fingerprint?: string | null) => string;

async function embedTexts(
  input: { model: string; texts: string[]; signal: AbortSignal },
  post: Post,
  versionOf: VersionOf,
) {
  const request = { model: input.model, input: input.texts };
  const body = (await (await post('/embeddings', request, input.signal)).json()) as EmbeddingList;
  const vectors = [...(body.data ?? [])]
    .sort((a, b) => a.index - b.index)
    .map((entry) => entry.embedding);
  if (vectors.length !== input.texts.length) {
    throw new UpstreamError('/embeddings: wrong number of embeddings');
  }
  const usage = {
    modelVersion: versionOf(body.model ?? input.model),
    inputTokens: body.usage?.prompt_tokens ?? null,
    outputTokens: null,
  };
  return { vectors, usage };
}

interface EmbeddingList {
  model?: string;
  data?: { index: number; embedding: number[] }[];
  usage?: { prompt_tokens?: number };
}

interface RerankList {
  model?: string;
  results?: { index: number; relevance_score: number }[];
  usage?: { total_tokens?: number };
}

async function* chatStream(
  input: ChatInput,
  post: Post,
  versionOf: VersionOf,
): AsyncIterable<ChatEvent> {
  const body = {
    model: input.model,
    messages: input.messages,
    stream: true,
    stream_options: { include_usage: true },
    ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
    ...(input.maxTokens !== undefined ? { max_tokens: input.maxTokens } : {}),
  };
  const response = await post('/chat/completions', body, input.signal);
  let last: StreamChunk = {};
  let finished = false;
  for await (const line of lines(response)) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (data === '[DONE]') {
      finished = true;
      break;
    }
    const chunk = JSON.parse(data) as StreamChunk;
    const text = chunk.choices?.[0]?.delta?.content;
    if (text) yield { type: 'delta', text };
    last = { ...last, ...chunk };
  }
  if (!finished) throw new UpstreamError('/chat/completions: stream ended early');
  yield {
    type: 'done',
    usage: {
      modelVersion: versionOf(last.model ?? input.model, last.system_fingerprint),
      inputTokens: last.usage?.prompt_tokens ?? null,
      outputTokens: last.usage?.completion_tokens ?? null,
    },
  };
}
