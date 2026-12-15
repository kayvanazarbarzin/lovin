// SSRF guard for admin-entered URLs (security rules: block private ranges unless the target is an
// allowlisted internal service). Every address the host resolves to must be public; `internalHosts`
// (`host:port`, set by the operator, never by the admin UI) names the internal services allowed.
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const blocked = new BlockList();
const IPV4: [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
];
// IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) are matched against the IPv4 ranges by BlockList.
const IPV6: [string, number][] = [
  ['::', 127], // unspecified and loopback
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
];
for (const [network, prefix] of IPV4) blocked.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of IPV6) blocked.addSubnet(network, prefix, 'ipv6');

/** Whether an address lies in a private, loopback, link-local or otherwise non-public range. */
export function isPrivateAddress(address: string, family: number): boolean {
  return blocked.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

export type OutboundCheck =
  { ok: true } | { ok: false; reason: 'url_scheme' | 'host_unresolvable' | 'private_address' };

/** `host:port` of a URL, lower case, with the scheme's default port. */
export function hostPort(url: URL): string {
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return `${url.hostname.toLowerCase()}:${port}`;
}

async function addresses(host: string) {
  const family = isIP(host);
  if (family) return [{ address: host, family }];
  return lookup(host, { all: true }).catch(() => []);
}

/** Whether `raw` may be called: http(s) to public addresses only, or a host on `internalHosts`. */
export async function checkOutboundUrl(
  raw: string,
  options: { internalHosts?: readonly string[] } = {},
): Promise<OutboundCheck> {
  const url = URL.parse(raw);
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:'))
    return { ok: false, reason: 'url_scheme' };
  const allowed = new Set(options.internalHosts?.map((entry) => entry.trim().toLowerCase()));
  if (allowed.has(hostPort(url))) return { ok: true };
  const resolved = await addresses(url.hostname.replace(/^\[|\]$/g, ''));
  if (!resolved.length) return { ok: false, reason: 'host_unresolvable' };
  const inside = resolved.some(({ address, family }) => isPrivateAddress(address, family));
  return inside ? { ok: false, reason: 'private_address' } : { ok: true };
}

/** Status of a GET that does not follow redirects; null when nothing answered in time. */
export async function probeStatus(url: string, timeoutMs = 10_000): Promise<number | null> {
  try {
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    await response.body?.cancel();
    return response.status;
  } catch {
    return null;
  }
}
