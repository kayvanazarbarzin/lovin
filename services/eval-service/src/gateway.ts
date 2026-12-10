// Client of the AI gateway's `POST /v1/chat` for the judges (ADR-009 §4, T-404): purpose `judge`
// (the model the system admin picked, else the chat model), temperature 0, the whole answer at once.
// Never throws: a refusal, a stream error, a timeout or an unreachable gateway is a result with a code.

export interface GatewayClient {
  /** Gateway base URL, e.g. http://ai-gateway:3002 */
  url: string;
  token: () => Promise<string>;
  timeoutMs?: number;
}

export type Completion =
  | { ok: true; text: string; traceId: string; modelVersion: string; tokens: number }
  | { ok: false; code: string };

interface Done {
  trace_id?: string;
  model_version?: string;
  input_tokens?: number;
  output_tokens?: number;
}

const isTimeout = (error: unknown) =>
  error instanceof DOMException && (error.name === 'TimeoutError' || error.name === 'AbortError');

function eventOf(block: string) {
  const name = /^event: (.+)$/m.exec(block)?.[1];
  const data = JSON.parse(/^data: (.+)$/m.exec(block)?.[1] ?? '{}') as Record<string, unknown>;
  return { name, data };
}

async function readEvents(body: NonNullable<Response['body']>): Promise<Completion> {
  let buffer = '';
  let text = '';
  for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
      const { name, data } = eventOf(buffer.slice(0, end));
      buffer = buffer.slice(end + 2);
      if (name === 'delta') text += typeof data['text'] === 'string' ? data['text'] : '';
      if (name === 'error') return { ok: false, code: 'GATEWAY_STREAM_FAILED' };
      if (name !== 'done') continue;
      const done = data as Done;
      const tokens = (done.input_tokens ?? 0) + (done.output_tokens ?? 0);
      const modelVersion = done.model_version ?? '';
      return { ok: true, text, traceId: done.trace_id ?? '', modelVersion, tokens };
    }
  }
  return { ok: false, code: 'GATEWAY_STREAM_ENDED' };
}

async function refusal(response: Response): Promise<Completion> {
  const body = (await response.json().catch(() => null)) as { code?: unknown } | null;
  return {
    ok: false,
    code: typeof body?.code === 'string' ? body.code : `HTTP_${response.status}`,
  };
}

export async function complete(
  gateway: GatewayClient,
  input: { system: string; user: string; maxTokens: number },
): Promise<Completion> {
  let token: string;
  try {
    token = await gateway.token();
  } catch {
    return { ok: false, code: 'TOKEN_FAILED' };
  }
  try {
    const response = await fetch(new URL('/v1/chat', gateway.url), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        purpose: 'judge',
        temperature: 0,
        max_tokens: input.maxTokens,
        messages: [
          { role: 'system', content: input.system },
          { role: 'user', content: input.user },
        ],
      }),
      signal: AbortSignal.timeout(gateway.timeoutMs ?? 300_000),
    });
    if (!response.ok || !response.body) return await refusal(response);
    return await readEvents(response.body);
  } catch (error) {
    if (isTimeout(error)) return { ok: false, code: 'TIMEOUT' };
    // A malformed event is the gateway's fault, not the network's.
    return {
      ok: false,
      code: error instanceof SyntaxError ? 'GATEWAY_STREAM_FAILED' : 'UNREACHABLE',
    };
  }
}
