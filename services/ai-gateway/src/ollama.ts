// Ollama provider (ADR-004 §1, default local provider). Chat streams NDJSON so time-to-first-token
// is measured; thinking is turned off and any <think> block is stripped from the answer.
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}
export interface ChatResult {
  text: string;
  ttftMs: number;
  totalMs: number;
  outputTokens: number;
  tokensPerSecond: number;
}

interface Chunk {
  message?: { content?: string };
  done?: boolean;
  eval_count?: number;
  eval_duration?: number;
  error?: string;
}

/** Splits an NDJSON buffer into parsed lines and the incomplete rest. */
export function splitNdjson(buffer: string): { chunks: Chunk[]; rest: string } {
  const lines = buffer.split('\n');
  const rest = lines.pop() ?? '';
  const chunks = lines.filter((line) => line.trim()).map((line) => JSON.parse(line) as Chunk);
  return { chunks, rest };
}

/** Reads the chat stream: time to first token, full text and Ollama's token counters. */
async function readStream(response: Response, started: number): Promise<ChatResult> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Ollama returned no body');
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let ttftMs = 0;
  let last: Chunk = {};
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    const parsed = splitNdjson(buffer + decoder.decode(read.value, { stream: true }));
    buffer = parsed.rest;
    for (const chunk of parsed.chunks) {
      if (chunk.error) throw new Error(`Ollama: ${chunk.error}`);
      if (chunk.message?.content && !ttftMs) ttftMs = performance.now() - started;
      text += chunk.message?.content ?? '';
      last = chunk;
    }
  }
  const seconds = (last.eval_duration ?? 0) / 1e9;
  return {
    text: stripThinking(text),
    ttftMs,
    totalMs: performance.now() - started,
    outputTokens: last.eval_count ?? 0,
    tokensPerSecond: seconds > 0 ? (last.eval_count ?? 0) / seconds : 0,
  };
}

export const stripThinking = (text: string) => text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();

export function ollamaProvider(options: { baseUrl: string }) {
  const base = options.baseUrl.replace(/\/$/, '');
  async function post(path: string, body: unknown, timeoutMs: number) {
    const response = await fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`Ollama ${path} failed: HTTP ${response.status}`);
    return response;
  }
  return {
    async chat(input: {
      model: string;
      messages: ChatMessage[];
      options?: Record<string, number>;
    }) {
      const started = performance.now();
      const body = {
        model: input.model,
        messages: input.messages,
        stream: true,
        think: false,
        options: input.options ?? {},
      };
      const response = await post('/api/chat', body, 600_000);
      return readStream(response, started);
    },
    async embed(model: string, input: string[]): Promise<number[][]> {
      const response = await post('/api/embed', { model, input }, 600_000);
      return ((await response.json()) as { embeddings: number[][] }).embeddings;
    },
    /** Downloads a model if missing (blocking; large models take minutes). */
    async pull(model: string): Promise<void> {
      await post('/api/pull', { model, stream: false }, 3_600_000);
    },
  };
}

export type OllamaProvider = ReturnType<typeof ollamaProvider>;
