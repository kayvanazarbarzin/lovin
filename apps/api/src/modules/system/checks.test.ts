import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkComponents, httpProbe, OFF } from './checks.ts';

let base = '';
const server = createServer((request, response) => {
  const status = request.url === '/refused' ? 403 : 200;
  response
    .writeHead(status, { 'content-type': 'application/json' })
    .end(JSON.stringify({ version: '2.0.1' }));
});
beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
});

describe('checkComponents', () => {
  it('reports up with the version, down on a failure and off when nothing names the component', async () => {
    const result = await checkComponents([
      { name: 'a', kind: 'app', probe: () => Promise.resolve('1.0.0') },
      { name: 'b', kind: 'engine', probe: () => Promise.reject(new Error('refused')) },
      { name: 'c', kind: 'engine', probe: null },
      { name: 'd', kind: 'gateway', probe: () => Promise.resolve(OFF) },
    ]);
    expect(result).toEqual([
      { name: 'a', kind: 'app', status: 'up', version: '1.0.0' },
      { name: 'b', kind: 'engine', status: 'down', version: null },
      { name: 'c', kind: 'engine', status: 'off', version: null },
      { name: 'd', kind: 'gateway', status: 'off', version: null },
    ]);
  });
});

describe('httpProbe', () => {
  it('reads the JSON version of a 2xx answer', async () => {
    await expect(httpProbe(async () => `${base}/health`)()).resolves.toBe('2.0.1');
  });

  it('refuses a 403 unless any answer counts', async () => {
    await expect(httpProbe(async () => `${base}/refused`)()).rejects.toThrow('status 403');
    await expect(httpProbe(async () => `${base}/refused`, 'any')()).resolves.toBe('2.0.1');
  });

  it('is off without a URL and fails when nothing listens', async () => {
    await expect(httpProbe(async () => null)()).resolves.toBe(OFF);
    await expect(httpProbe(async () => 'http://127.0.0.1:1/')()).rejects.toThrow();
  });
});
