// Server-sent events over a Postgres LISTEN channel (tasks board, notifications, inbox): the
// response is hijacked, `flush` runs on every NOTIFY the `wakes` filter accepts, a heartbeat keeps
// proxies from closing the stream, and the listener is released when the client goes away.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';

export interface SseEvent {
  id: string;
  event: string;
  data: unknown;
}

const HEARTBEAT_MS = 15_000;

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
  const listener = await pool.connect();
  reply.hijack();
  reply.raw.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
    connection: 'keep-alive',
  });
  reply.raw.write(': connected\n\n');
  const send = (event: SseEvent) =>
    reply.raw.write(
      `id: ${event.id}\nevent: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`,
    );
  listener.on('notification', (message) => {
    if (input.wakes && !input.wakes(message.payload)) return;
    void input.flush(send).catch(() => reply.raw.end());
  });
  await listener.query(`LISTEN ${input.channel}`);
  const heartbeat = setInterval(() => reply.raw.write(': ping\n\n'), HEARTBEAT_MS);
  request.raw.on('close', () => {
    clearInterval(heartbeat);
    void listener.query(`UNLISTEN ${input.channel}`).finally(() => listener.release());
  });
}
