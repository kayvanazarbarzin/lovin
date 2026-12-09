// AI gateway stand-in for guard tests (T-318): answers each `POST /v1/chat` with the next queued
// text as one SSE delta, then `done` with a trace row it writes for the tenant (as the real
// gateway does), so callers can add guard flags to it.
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type pg from 'pg';

export async function startStubGateway(pool: pg.Pool, tenantId: string) {
  const replies: string[] = [];
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      void (async () => {
        const { rows } = await pool.query<{ id: string }>(
          `INSERT INTO aiml.response_trace (tenant_id, correlation_id, model_version)
           VALUES ($1, $2, 'stub-model') RETURNING id`,
          [tenantId, randomUUID()],
        );
        const text = replies.shift() ?? '';
        const done = { trace_id: rows[0]?.id, model_version: 'stub-model' };
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(
          `event: delta\ndata: ${JSON.stringify({ text })}\n\n` +
            `event: done\ndata: ${JSON.stringify(done)}\n\n`,
        );
      })();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const gateway = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    token: async () => 'stub',
  };
  return { gateway, replies, close: () => server.close() };
}
