// Ollama driver (default, profile S). Chat streams NDJSON with thinking off; the model version is
// the tag plus its digest from /api/tags, so a re-pulled tag shows up in the trace. Ollama has no
// rerank endpoint: rerank orders documents by embedding similarity to the query.
import { cosine } from './bench/score.ts';
import {
  lines,
  postJson,
  UpstreamError,
  type ChatEvent,
  type ChatInput,
  type Provider,
  type Usage,
} from './provider.ts';

interface ChatChunk {
  message?: { content?: string };
  done?: boolean;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
}

export function ollamaDriver(options: { baseUrl: string }): Provider {
  const base = options.baseUrl.replace(/\/$/, '');
  const digests = new Map<string, string>();

  async function version(model: string, signal: AbortSignal): Promise<string> {
    if (!digests.has(model)) {
      const response = await fetch(base + '/api/tags', { signal });
      const body = response.ok ? ((await response.json()) as TagList) : { models: [] };
      for (const entry of body.models ?? []) digests.set(entry.name, entry.digest.slice(0, 12));
    }
    const digest = digests.get(model) ?? digests.get(model + ':latest');
    return `ollama:${model}${digest ? '@' + digest : ''}`;
  }

  async function embedOnce(model: string, texts: string[], signal: AbortSignal) {
    const response = await postJson(base + '/api/embed', { model, input: texts }, { signal });
    const body = (await response.json()) as { embeddings?: number[][]; prompt_eval_count?: number };
    if (!body.embeddings || body.embeddings.length !== texts.length) {
      throw new UpstreamError('/api/embed: wrong number of embeddings');
    }
    const usage: Usage = {
      modelVersion: await version(model, signal),
      inputTokens: body.prompt_eval_count ?? null,
      outputTokens: null,
    };
    return { vectors: body.embeddings, usage };
  }

  return {
    async ping(signal) {
      const response = await fetch(base + '/api/version', { signal });
      if (!response.ok) throw new UpstreamError('/api/version', response.status);
    },
    chat: (input) => chatStream(base, input, version),
    embed: (input) => embedOnce(input.model, input.texts, input.signal),
    async rerank(input) {
      const texts = [input.query, ...input.documents];
      const { vectors, usage } = await embedOnce(input.model, texts, input.signal);
      const [query = [], ...documents] = vectors;
      return { scores: documents.map((vector) => cosine(query, vector)), usage };
    },
  };
}

interface TagList {
  models?: { name: string; digest: string }[];
}

async function* chatStream(
  base: string,
  input: ChatInput,
  version: (model: string, signal: AbortSignal) => Promise<string>,
): AsyncIterable<ChatEvent> {
  const options: Record<string, number> = {};
  if (input.temperature !== undefined) options['temperature'] = input.temperature;
  if (input.maxTokens !== undefined) options['num_predict'] = input.maxTokens;
  const body = {
    model: input.model,
    messages: input.messages,
    stream: true,
    think: false,
    options,
  };
  const response = await postJson(base + '/api/chat', body, { signal: input.signal });
  let thinking = false;
  let last: ChatChunk = {};
  for await (const line of lines(response)) {
    const chunk = JSON.parse(line) as ChatChunk;
    if (chunk.error) throw new UpstreamError(`/api/chat: ${chunk.error}`);
    const text = chunk.message?.content ?? '';
    // Some models still emit a <think> block; it is never forwarded.
    if (text.includes('<think>')) thinking = true;
    if (!thinking && text) yield { type: 'delta', text };
    if (text.includes('</think>')) thinking = false;
    last = chunk;
  }
  if (!last.done) throw new UpstreamError('/api/chat: stream ended early');
  yield {
    type: 'done',
    usage: {
      modelVersion: await version(input.model, input.signal),
      inputTokens: last.prompt_eval_count ?? null,
      outputTokens: last.eval_count ?? null,
    },
  };
}
