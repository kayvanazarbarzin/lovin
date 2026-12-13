// Test support for call analysis (T-523): what T-522 leaves behind — a finished inbound call of the
// `support` queue with its recording kept on the PBX and a redacted transcript waiting for review —
// without object storage or speech to text. One transcript segment per line. `fakeChatGateway` stands
// in for the AI gateway's `/v1/chat` when a test is about the queue, not the model.
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type pg from 'pg';

export interface TranscribedCall {
  call: string;
  transcript: string;
}

const one = async (pool: pg.Pool, sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

/** A PBX connection of an existing tenant. */
export const pbxConnection = (pool: pg.Pool, tenant: string) =>
  one(
    pool,
    `INSERT INTO call.pbx_connection (tenant_id, name, host, port, tls, inbound_contexts)
     VALUES ($1, 'PBX', 'pbx-a', 5038, false, '{from-trunk}') RETURNING id`,
    [tenant],
  );

export async function transcribedCall(
  pool: pg.Pool,
  input: { tenant: string; connection: string; agent: string | null; lines: string[] },
): Promise<TranscribedCall> {
  const call = await one(
    pool,
    `INSERT INTO call.call (tenant_id, connection_id, linkedid, direction, queue, agent_user_id,
       caller_number, started_at, ended_at)
     VALUES ($1, $2, $3, 'inbound', 'support', $4, '+989121234567', now() - interval '5 minutes', now())
     RETURNING id`,
    [input.tenant, input.connection, `analysis.${Date.now()}.${Math.random()}`, input.agent],
  );
  const recording = await one(
    pool,
    `INSERT INTO call.recording (tenant_id, call_id, storage, locator, retain_until)
     VALUES ($1, $2, 'pbx', 'analysis.wav', now() + interval '180 days') RETURNING id`,
    [input.tenant, call],
  );
  const transcript = await one(
    pool,
    `INSERT INTO call.transcript (tenant_id, recording_id, call_id, status, current_version)
     VALUES ($1, $2, $3, 'review', 1) RETURNING id`,
    [input.tenant, recording, call],
  );
  const segments = input.lines.map((text, index) => ({
    start: index * 5,
    end: index * 5 + 5,
    text,
  }));
  await pool.query(
    `INSERT INTO call.transcript_version (tenant_id, transcript_id, number, segments, origin)
     VALUES ($1, $2, 1, $3, 'stt')`,
    [input.tenant, transcript, JSON.stringify(segments)],
  );
  return { call, transcript };
}

/** A model answer (streamed like the gateway does) or a refusal with the gateway's status and code. */
export type ChatReply = { answer: string } | { status: number; code: string };

export interface FakeChat {
  gateway: { url: string; token: () => Promise<string> };
  /** Taken in order; when none is left the gateway answers 502 UPSTREAM_FAILED. */
  replies: ChatReply[];
  calls: () => number;
  close: () => Promise<void>;
}

const sse = (event: string, data: object) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

export async function fakeChatGateway(): Promise<FakeChat> {
  const replies: ChatReply[] = [];
  let calls = 0;
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      calls += 1;
      const reply = replies.shift() ?? { status: 502, code: 'UPSTREAM_FAILED' };
      if ('status' in reply) {
        response.writeHead(reply.status, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ code: reply.code }));
        return;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(sse('delta', { text: reply.answer }));
      response.end(sse('done', { trace_id: randomUUID(), model_version: 'fake:chat@1' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    gateway: { url: `http://127.0.0.1:${port}`, token: async () => 'test-token' },
    replies,
    calls: () => calls,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
