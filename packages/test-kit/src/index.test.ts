import { createServer } from 'node:net';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { freePort, startOnFreePorts } from './index.ts';

// The message Docker gave in CI run 50722911470 when a host port was taken.
const TAKEN =
  '(HTTP code 500) server error - failed to set up container networking: driver failed programming external connectivity on endpoint sad_moore (6fc4): Bind for 0.0.0.0:45731 failed: port is already allocated';

describe('freePort', () => {
  it('returns a port that can be bound on 127.0.0.1', async () => {
    const port = await freePort();
    const server = createServer().listen(port, '127.0.0.1');
    await once(server, 'listening');
    server.close();
    expect(port).toBeGreaterThan(0);
  });

  it('never hands out the same port twice', async () => {
    const ports = await Promise.all(Array.from({ length: 50 }, () => freePort()));
    expect(new Set(ports).size).toBe(50);
  });
});

describe('startOnFreePorts', () => {
  it('starts again, with new ports, when Docker says a port is taken', async () => {
    const ports: number[] = [];
    const started = await startOnFreePorts(async () => {
      ports.push(await freePort());
      if (ports.length === 1) throw new Error(TAKEN);
      return 'started';
    });
    expect(started).toBe('started');
    expect(ports).toHaveLength(2);
    expect(ports[1]).not.toBe(ports[0]);
  });

  it('gives up after three refused starts', async () => {
    let attempts = 0;
    const start = startOnFreePorts(() => {
      attempts += 1;
      return Promise.reject(new Error('listen tcp4 0.0.0.0:5432: bind: address already in use'));
    });
    await expect(start).rejects.toThrow('address already in use');
    expect(attempts).toBe(3);
  });

  it('does not start again on any other error', async () => {
    let attempts = 0;
    const start = startOnFreePorts(() => {
      attempts += 1;
      return Promise.reject(new Error('pull access denied for lavin/missing'));
    });
    await expect(start).rejects.toThrow('pull access denied');
    expect(attempts).toBe(1);
  });
});
