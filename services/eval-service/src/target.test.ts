import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ask, targetSchema } from './target.ts';

type Handler = (request: IncomingMessage, response: ServerResponse, body: string) => void;
let handler: Handler = (_request, response) => response.end();
const seen: { authorization: string | undefined; body: unknown }[] = [];
const server = createServer((request, response) => {
  let body = '';
  request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
  request.on('end', () => {
    seen.push({ authorization: request.headers.authorization, body: JSON.parse(body || 'null') });
    handler(request, response, body);
  });
});
let url = '';

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const json = (status: number, value: unknown) => (_r: IncomingMessage, response: ServerResponse) =>
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
const question = { key: 'hours', turns: [{ role: 'user' as const, content: 'ساعت کاری؟' }] };
const runId = randomUUID();
const api = () => ({ url, token: async () => 'token-1', timeoutMs: 500 });
const remote = targetSchema.parse({ adapter: 'local_chat' });

describe('fixture target', () => {
  const target = targetSchema.parse({
    adapter: 'fixture',
    answers: { hours: { text: 'شنبه تا چهارشنبه' } },
  });

  it('answers recorded cases by key and reports a missing one as an error', async () => {
    expect(await ask(target, question, { runId, api: null })).toMatchObject({
      ok: true,
      kind: 'answer',
      text: 'شنبه تا چهارشنبه',
      sources: [],
      modelVersion: 'fixture',
    });
    expect(await ask(target, { ...question, key: 'other' }, { runId, api: null })).toEqual({
      ok: false,
      code: 'FIXTURE_MISSING',
      latencyMs: 0,
    });
  });

  it('refuses a case whose conversation does not end with the user', async () => {
    const turns = [{ role: 'assistant' as const, content: 'سلام' }];
    expect(await ask(target, { key: 'hours', turns }, { runId, api: null })).toMatchObject({
      ok: false,
      code: 'LAST_TURN_NOT_USER',
    });
  });
});

describe('API chat targets', () => {
  it('posts the run and the turns with the service token and maps the answer', async () => {
    const chunk = {
      chunk_id: randomUUID(),
      document_id: randomUUID(),
      doc_version: 2,
      title: 'ساعت',
    };
    const traceId = randomUUID();
    handler = json(200, {
      kind: 'answer',
      text: 'شنبه تا چهارشنبه [1]',
      citations: [chunk],
      handoff_reason: null,
      trace: {
        id: traceId,
        model_version: 'qwen2.5:7b',
        prompt_version_id: null,
        duration_ms: 9,
        safety_flags: [],
      },
    });
    const result = await ask(remote, question, { runId, api: api() });
    expect(result).toMatchObject({
      ok: true,
      kind: 'answer',
      sources: [chunk],
      traceId,
      modelVersion: 'qwen2.5:7b',
      promptVersionId: null,
    });
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(seen.at(-1)).toEqual({
      authorization: 'Bearer token-1',
      body: { run_id: runId, turns: question.turns },
    });
  });

  it('turns refusals, bad answers, timeouts, dead hosts and token failures into error codes', async () => {
    handler = json(409, { code: 'RUN_NOT_ANSWERABLE' });
    expect(await ask(remote, question, { runId, api: api() })).toMatchObject({
      ok: false,
      code: 'RUN_NOT_ANSWERABLE',
    });
    handler = json(500, 'oops');
    expect(await ask(remote, question, { runId, api: api() })).toMatchObject({
      ok: false,
      code: 'HTTP_500',
    });
    handler = json(200, { kind: 'answer' });
    expect(await ask(remote, question, { runId, api: api() })).toMatchObject({
      ok: false,
      code: 'INVALID_ANSWER',
    });
    handler = () => undefined;
    expect(await ask(remote, question, { runId, api: api() })).toMatchObject({
      ok: false,
      code: 'TIMEOUT',
    });
    const dead = { url: 'http://127.0.0.1:1', token: async () => 't' };
    expect(await ask(remote, question, { runId, api: dead })).toMatchObject({
      ok: false,
      code: 'UNREACHABLE',
    });
    const noToken = { url, token: () => Promise.reject(new Error('refused')) };
    expect(await ask(remote, question, { runId, api: noToken })).toMatchObject({
      ok: false,
      code: 'TOKEN_FAILED',
    });
    expect(await ask(remote, question, { runId, api: null })).toMatchObject({
      ok: false,
      code: 'API_NOT_CONFIGURED',
    });
  });
});
