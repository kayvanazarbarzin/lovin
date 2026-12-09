import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { checkOutboundUrl, hostPort, probeStatus } from './outbound.ts';

describe('checkOutboundUrl (SSRF guard)', () => {
  it.each([
    'http://127.0.0.1:8090',
    'http://10.1.2.3',
    'http://172.20.0.5:11434',
    'http://192.168.1.10',
    'http://169.254.169.254/latest/meta-data',
    'http://100.64.0.1',
    'http://[::1]:8080',
    'http://[fd00::1]',
    'http://[::ffff:127.0.0.1]',
    'http://0.0.0.0',
    'http://localhost:11434',
  ])('refuses %s', async (url) => {
    expect(await checkOutboundUrl(url)).toEqual({ ok: false, reason: 'private_address' });
  });

  it('allows public addresses and allowlisted internal services', async () => {
    expect(await checkOutboundUrl('https://8.8.8.8/x')).toEqual({ ok: true });
    const internalHosts = ['ollama:11434', ' 127.0.0.1:8090 '];
    expect(await checkOutboundUrl('http://127.0.0.1:8090/v1', { internalHosts })).toEqual({
      ok: true,
    });
    // The allowlist is per port: another port on the same host stays refused.
    expect((await checkOutboundUrl('http://127.0.0.1:8091', { internalHosts })).ok).toBe(false);
  });

  it('refuses other schemes and names that do not resolve', async () => {
    expect(await checkOutboundUrl('ftp://8.8.8.8')).toEqual({ ok: false, reason: 'url_scheme' });
    expect(await checkOutboundUrl('not a url')).toEqual({ ok: false, reason: 'url_scheme' });
    expect(await checkOutboundUrl('http://no-such-host.invalid')).toEqual({
      ok: false,
      reason: 'host_unresolvable',
    });
  }, 30_000);

  it('hostPort adds the default port', () => {
    expect(hostPort(new URL('https://Tapi.Bale.ai/bot'))).toBe('tapi.bale.ai:443');
    expect(hostPort(new URL('http://ollama:11434'))).toBe('ollama:11434');
  });
});

describe('probeStatus', () => {
  it('returns the status without following redirects, null when nothing answers', async () => {
    const server = createServer((_request, response) =>
      response.writeHead(302, { location: 'http://169.254.169.254/' }).end(),
    );
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const port = (server.address() as AddressInfo).port;
    expect(await probeStatus(`http://127.0.0.1:${port}/`)).toBe(302);
    server.close();
    expect(await probeStatus('http://127.0.0.1:1/', 2_000)).toBeNull();
  });
});
