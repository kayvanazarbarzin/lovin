// One contract for every model runtime (ADR-004 §1): chat streams, embed and rerank answer at once.
// Every result carries the usage the trace row needs (model version, token counts).
import type { ChatMessage } from './ollama.ts';

export interface Usage {
  /** Provider, model name and, when the runtime reports one, its digest or fingerprint. */
  modelVersion: string;
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface ChatInput {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  signal: AbortSignal;
}

export type ChatEvent = { type: 'delta'; text: string } | { type: 'done'; usage: Usage };

export interface Provider {
  chat(input: ChatInput): AsyncIterable<ChatEvent>;
  embed(input: { model: string; texts: string[]; signal: AbortSignal }): Promise<{
    vectors: number[][];
    usage: Usage;
  }>;
  /** One relevance score per document, in the order the documents were given. */
  rerank(input: {
    model: string;
    query: string;
    documents: string[];
    signal: AbortSignal;
  }): Promise<{ scores: number[]; usage: Usage }>;
  /** Readiness (T-412): resolves when the runtime answers, throws when it does not. */
  ping(signal: AbortSignal): Promise<void>;
}

/** The runtime answered with an error or an unreadable body; the gateway reports 502. */
export class UpstreamError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

export async function postJson(
  url: string,
  body: unknown,
  options: { signal: AbortSignal; apiKey?: string | undefined },
): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (options.apiKey) headers['authorization'] = `Bearer ${options.apiKey}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: options.signal,
      redirect: 'error',
    });
  } catch (error) {
    if (options.signal.aborted) throw error;
    throw new UpstreamError(`${new URL(url).pathname}: ${(error as Error).message}`);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new UpstreamError(`${new URL(url).pathname}: HTTP ${response.status}`, response.status);
  }
  return response;
}

/** Yields the complete lines of a streamed body (NDJSON or SSE). */
export async function* lines(response: Response): AsyncIterable<string> {
  if (!response.body) throw new UpstreamError('empty body');
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const part of response.body) {
    buffer += decoder.decode(part as Uint8Array, { stream: true });
    const complete = buffer.split('\n');
    buffer = complete.pop() ?? '';
    for (const line of complete) if (line.trim()) yield line.trim();
  }
  if (buffer.trim()) yield buffer.trim();
}
