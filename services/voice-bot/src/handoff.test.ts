// The bot's hand-off request to the API (T-559) against a local HTTP server: the turns the agent
// sees, the request itself, no answer (wait as for a 202) and a refusal surfacing its code.
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { apiHandoff } from './handoff.ts';
import { handoffTurns } from './turns.ts';

const servers: ReturnType<typeof createServer>[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

interface Seen {
  url?: string;
  authorization?: string;
  body?: unknown;
}

async function api(status: number, answer: object) {
  const seen: Seen = {};
  const server = createServer((request: IncomingMessage, response) => {
    let text = '';
    request.on('data', (chunk: Buffer) => (text += chunk.toString()));
    request.on('end', () => {
      Object.assign(seen, { url: request.url, authorization: request.headers.authorization, body: JSON.parse(text) });
      response.writeHead(status, { 'content-type': 'application/problem+json' }).end(JSON.stringify(answer));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { seen, handOff: apiHandoff({ baseUrl, token: async () => 'bot-token' }) };
}

const REQUEST = {
  call: '17344494-5000-0000-0000-000000000012',
  uniqueId: '1734449450.12',
  reason: 'handoff' as const,
  lines: [
    { role: 'user' as const, content: 'وضعیت پرونده‌ام چیست؟' },
    { role: 'assistant' as const, content: 'لطفاً شماره پرونده را بگویید.' },
    { role: 'user' as const, content: 'اپراتور' },
  ],
};

describe('hand-off through the API', () => {
  it('keeps the caller and bot lines for the agent: no system text or empty lines, the last 24', () => {
    const lines = [
      { role: 'system' as const, content: 'prompt' },
      { role: 'user' as const, content: '  ' },
      ...Array.from({ length: 30 }, (_, index) => ({ role: 'user' as const, content: `خط ${index}` })),
      { role: 'assistant' as const, content: 'ب'.repeat(2_500) },
    ];
    const turns = handoffTurns(lines);
    expect(turns).toHaveLength(24);
    expect(turns[0]).toEqual({ role: 'caller', text: 'خط 7' });
    expect(turns.at(-1)).toEqual({ role: 'bot', text: 'ب'.repeat(2_000) });
  });

  it('asks the API with the channel id, the reason and the turns; 202 means the PBX takes the call', async () => {
    const { seen, handOff } = await api(202, { id: 'x', call_id: 'y', status: 'requested' });
    expect(await handOff(REQUEST)).toBe(true);
    expect(seen).toEqual({
      url: '/api/v1/cti/calls/handoff',
      authorization: 'Bearer bot-token',
      body: {
        channel_id: '1734449450.12',
        reason: 'handoff',
        turns: [
          { role: 'caller', text: 'وضعیت پرونده‌ام چیست؟' },
          { role: 'bot', text: 'لطفاً شماره پرونده را بگویید.' },
          { role: 'caller', text: 'اپراتور' },
        ],
      },
    });
  });

  it('waits as after a 202 when the API does not answer: the request may be stored', async () => {
    const { handOff } = await api(202, {});
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));
    const unanswered = apiHandoff({ baseUrl: `http://127.0.0.1:${port}`, token: async () => 'bot-token' });
    expect(await unanswered(REQUEST)).toBe(true);
    expect(await handOff(REQUEST)).toBe(true);
  });

  it('reports a refusal with its code, and asks nothing without a channel id', async () => {
    const { seen, handOff } = await api(409, { code: 'HANDOFF_EXISTS' });
    await expect(handOff(REQUEST)).rejects.toThrow('hand-off refused: 409 HANDOFF_EXISTS');
    const idle = await api(202, {});
    expect(await idle.handOff({ ...REQUEST, uniqueId: undefined })).toBe(false);
    expect(idle.seen).toEqual({});
    expect(seen.url).toBe('/api/v1/cti/calls/handoff');
  });
});
