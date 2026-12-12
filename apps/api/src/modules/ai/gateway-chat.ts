// Client of the AI gateway's `POST /v1/chat` (T-302) for the chat core (T-306). The gateway
// streams SSE (`delta`*, then `done` or `error`) and writes the trace row itself; this client sends
// the API's correlation id and what was fed to the model (retrieval ids, citations, safety flags).
import { readIntegrationEndpoints } from '@lavin/settings';

export interface AiGateway {
  url: string;
  token: () => Promise<string>;
  /** Address read before each call (T-350: the active `ai.gateway_url`); `url` otherwise. */
  current?: () => Promise<string>;
}

type Database = Parameters<typeof readIntegrationEndpoints>[0];

/** `gateway` whose address follows the active `ai.gateway_url` (T-350); `gateway.url` while unset. */
export function liveGateway(
  db: Database,
  gateway: { url: string; token: () => Promise<string> },
): AiGateway {
  const current = async () => (await readIntegrationEndpoints(db)).aiGatewayUrl ?? gateway.url;
  return { ...gateway, current };
}

export interface Citation {
  chunk_id: string;
  document_id: string;
  doc_version: number;
}

export interface ChatRequest {
  /** A registered prompt; without one the gateway answers with `purpose`'s model. */
  promptKey?: string;
  /** A given version of `promptKey` instead of the active one (EVAL runs, T-403). */
  promptVersionId?: string;
  purpose?: 'chat' | 'fast';
  maxTokens?: number;
  temperature?: number;
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[];
  correlationId: string;
  trace: { retrieval_ids: string[]; citations: Citation[]; safety_flags: string[] };
  /** A production answer (T-524): its channel and team; the gateway may sample it for EVAL. */
  context?: { channel: string; teamId?: string | undefined } | undefined;
  signal?: AbortSignal;
}

export type ChatEvent =
  { type: 'delta'; text: string } | { type: 'done'; traceId: string; modelVersion: string };

/** A refusal or failure of the gateway; `status`/`code` are what the API answers. */
export class GatewayError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(`AI gateway: ${code}`);
    this.status = status;
    this.code = code;
  }
}

async function refusal(response: Response) {
  const body = (await response.json().catch(() => ({}))) as { code?: string };
  if (body.code === 'PROMPT_NOT_ACTIVE') return new GatewayError(503, 'AI_PROMPT_NOT_ACTIVE');
  if (body.code === 'PROMPT_VERSION_NOT_FOUND')
    return new GatewayError(422, 'AI_PROMPT_VERSION_NOT_FOUND');
  if (response.status === 403) return new GatewayError(403, body.code ?? 'AI_REFUSED');
  return new GatewayError(502, 'AI_GATEWAY_FAILED');
}

function parseEvent(block: string): ChatEvent | undefined {
  const event = /^event: (.+)$/m.exec(block)?.[1];
  const data = JSON.parse(/^data: (.+)$/m.exec(block)?.[1] ?? '{}') as Record<string, string>;
  if (event === 'delta') return { type: 'delta', text: data['text'] ?? '' };
  if (event === 'done')
    return {
      type: 'done',
      traceId: data['trace_id'] ?? '',
      modelVersion: data['model_version'] ?? '',
    };
  if (event === 'error') throw new GatewayError(502, 'AI_GATEWAY_FAILED');
  return undefined;
}

/** The model's answer as it is generated; ends with one `done` event. */
export async function* chatStream(gateway: AiGateway, request: ChatRequest) {
  const base = gateway.current ? await gateway.current() : gateway.url;
  const response = await fetch(new URL('/v1/chat', base), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${await gateway.token()}`,
      'content-type': 'application/json',
      'x-correlation-id': request.correlationId,
    },
    body: JSON.stringify({
      prompt_key: request.promptKey,
      prompt_version_id: request.promptVersionId,
      purpose: request.purpose,
      max_tokens: request.maxTokens,
      temperature: request.temperature,
      messages: request.messages,
      trace: request.trace,
      context: request.context && {
        channel: request.context.channel,
        team_id: request.context.teamId,
      },
    }),
    signal: request.signal ?? AbortSignal.timeout(600_000),
  });
  if (!response.ok || !response.body) throw await refusal(response);
  let buffer = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    let end: number;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const event = parseEvent(buffer.slice(0, end));
      buffer = buffer.slice(end + 2);
      if (event) yield event;
    }
  }
}

/** The whole answer at once. */
export async function chatOnce(gateway: AiGateway, request: ChatRequest) {
  let text = '';
  for await (const event of chatStream(gateway, request)) {
    if (event.type === 'delta') text += event.text;
    else return { text, traceId: event.traceId, modelVersion: event.modelVersion };
  }
  throw new GatewayError(502, 'AI_GATEWAY_FAILED');
}
