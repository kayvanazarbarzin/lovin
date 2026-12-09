import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { liveFileServices, type FileEndpointsReading } from './live.ts';

/** S3 stand-in: answers 200 to everything and records `METHOD path`. */
function fakeS3() {
  const seen: string[] = [];
  const server = createServer((request, response) => {
    seen.push(`${request.method} ${request.url?.split('?')[0]}`);
    request.resume();
    request.on('end', () => response.writeHead(200, { ETag: '"x"' }).end());
  });
  return { seen, server };
}

function endpoint(server: Server) {
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const keys = { bucket: 'lavin', accessKeyId: 'a', secretAccessKey: 'b' };
const first = fakeS3();
const second = fakeS3();

beforeAll(async () => {
  await Promise.all(
    [first, second].map((s) => new Promise<void>((done) => s.server.listen(0, done))),
  );
});
afterAll(() => {
  first.server.close();
  second.server.close();
});

describe('liveFileServices', () => {
  it('is off while neither the setting nor .env names a store', async () => {
    const reading: FileEndpointsReading = { store: null, clamd: null };
    expect(await liveFileServices({ boot: null, read: async () => reading })).toBeNull();
  });

  it('uses .env while the setting is unset, then switches to the setting', async () => {
    let active: FileEndpointsReading = { store: null, clamd: null };
    const boot = { store: { endpoint: endpoint(first.server), ...keys }, clamd: null };
    const files = await liveFileServices({ boot, read: async () => active, ttlMs: 0 });
    await files?.store.put('a.txt', Buffer.from('a'), 'text/plain');
    expect(first.seen).toEqual(['HEAD /lavin/', 'PUT /lavin/a.txt']);

    active = { store: { endpoint: endpoint(second.server), ...keys }, clamd: null };
    await files?.store.put('b.txt', Buffer.from('b'), 'text/plain');
    await files?.store.put('c.txt', Buffer.from('c'), 'text/plain');
    // The bucket is ensured once per endpoint; the old store gets nothing more.
    expect(second.seen).toEqual(['HEAD /lavin/', 'PUT /lavin/b.txt', 'PUT /lavin/c.txt']);
    expect(first.seen).toHaveLength(2);
  });

  it('reads the scanner address before each scan and caches the reading', async () => {
    let reads = 0;
    const store = { endpoint: endpoint(first.server), ...keys };
    const files = await liveFileServices({
      boot: { store, clamd: { host: 'env-clamd', port: 3310 } },
      read: async () => {
        reads += 1;
        return { store: null, clamd: reads > 1 ? { host: 'set-clamd', port: 3311 } : null };
      },
      ttlMs: 60_000,
    });
    expect(files?.clamd?.host).toBe('env-clamd');
    expect(await files?.clamd?.current?.()).toEqual({ host: 'env-clamd', port: 3310 });
    expect(reads).toBe(1);
  });

  it('does not cache a failed reading', async () => {
    let calls = 0;
    const store = { endpoint: endpoint(first.server), ...keys };
    const read = async () => {
      calls += 1;
      if (calls === 2) throw new Error('database down');
      return { store, clamd: { host: 'clamd', port: 3310 } };
    };
    const files = await liveFileServices({ boot: null, read, ttlMs: 0 });
    await expect(files?.clamd?.current?.()).rejects.toThrow('database down');
    expect(await files?.clamd?.current?.()).toEqual({ host: 'clamd', port: 3310 });
  });
});
