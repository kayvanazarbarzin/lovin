// Server-sent events over a Postgres LISTEN channel (tasks board, notifications, inbox, CTI): the
// response is hijacked, `flush` runs on every NOTIFY the `wakes` filter accepts (and on every wake
// after a lost connection), a heartbeat keeps proxies from closing the stream, and the subscription
// ends when the client goes away. Since T-570 the streams share one listening connection
// (`listener.ts`); a stream that cannot listen ends at once, so the browser's EventSource retries.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { listen } from './listener.ts';

export interface SseEvent {
  id: string;
  event: string;
  data: unknown;
}

const HEARTBEAT_MS = 15_000;

function startStream(reply: FastifyReply) {
  reply.hijack();
  reply.raw.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
    connection: 'keep-alive',
  });
  reply.raw.write(': connected\n\n');
  return (event: SseEvent) =>
    reply.raw.write(
      `id: ${event.id}\nevent: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`,
    );
}

export async function openEventStream(
  pool: Pool,
  exchange: { request: FastifyRequest; reply: FastifyReply },
  input: {
    channel: string;
    flush: (send: (event: SseEvent) => void) => Promise<void>;
    /** Which NOTIFY payloads wake this stream (default: all). */
    wakes?: (payload: string | undefined) => boolean;
  },
) {
  const { request, reply } = exchange;
  const send = startStream(reply);
  // The client may leave while the subscription is still being made: then it ends right after.
  const subscription: { stop?: (() => void) | undefined; closed: boolean } = { closed: false };
  const heartbeat = setInterval(() => reply.raw.write(': ping\n\n'), HEARTBEAT_MS);
  request.raw.on('close', () => {
    subscription.closed = true;
    clearInterval(heartbeat);
    subscription.stop?.();
  });
  subscription.stop = await listen(pool, input.channel, (payload) => {
    if (payload !== undefined && input.wakes && !input.wakes(payload)) return;
    void input.flush(send).catch(() => reply.raw.end());
  }).catch(() => {
    clearInterval(heartbeat);
    reply.raw.end();
    return undefined;
  });
  if (subscription.closed) subscription.stop?.();
}
