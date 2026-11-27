import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { flowableClient, FlowableError } from './index.ts';

const seen: { auth: string | undefined; path: string | undefined }[] = [];
const server = createServer((request, response) => {
  seen.push({ auth: request.headers.authorization, path: request.url });
  if (request.url?.includes('/runtime/process-instances')) {
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({ message: 'Not found', exception: 'No process definition found for key x' }),
    );
    return;
  }
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(
    JSON.stringify({
      data: [{ id: 't1', name: 'بررسی', taskDefinitionKey: 'review', processInstanceId: 'p1' }],
    }),
  );
});
let baseUrl = '';

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/flowable-rest`;
});
afterAll(() => {
  server.close();
});

describe('Flowable client', () => {
  it('sends basic auth to the REST service path and returns task data', async () => {
    const client = flowableClient({ baseUrl, username: 'facade', password: 'secret' });
    expect(await client.tasks('p1')).toEqual([
      expect.objectContaining({ taskDefinitionKey: 'review' }),
    ]);
    expect(seen[0]).toEqual({
      auth: 'Basic ' + Buffer.from('facade:secret').toString('base64'),
      path: '/flowable-rest/service/runtime/tasks?processInstanceId=p1',
    });
  });

  it('turns engine errors into FlowableError with status and message, no credentials', async () => {
    const client = flowableClient({ baseUrl, username: 'facade', password: 'secret' });
    const error = await client.start('x').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FlowableError);
    expect(error).toMatchObject({
      status: 404,
      message: 'Not found: No process definition found for key x',
    });
    expect(String((error as Error).message)).not.toContain('secret');
  });
});
