// Shared helpers for Testcontainers-based integration tests.
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';

// Ports the WHATWG fetch spec blocks ("bad port"); Node's fetch refuses them. Only those above 1023
// matter: the OS never hands out lower ones.
const FETCH_BLOCKED = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669,
  6679, 6697, 10080,
]);

async function anyFreePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  return port;
}

/** Docker Desktop 29 on Windows ignores `HostPort: "0"`, so tests pick a free host port themselves. */
export async function freePort(): Promise<number> {
  for (;;) {
    const port = await anyFreePort();
    if (!FETCH_BLOCKED.has(port)) return port;
  }
}

/**
 * Ryuk (the crash-cleanup sidecar) also needs a random host port, which Docker Desktop 29 on
 * Windows does not bind. Locally afterAll stops the containers; CI (Linux) keeps Ryuk on.
 * Call at module top, before the first container starts.
 */
export function disableRyukOnWindows(): void {
  if (process.platform === 'win32') process.env['TESTCONTAINERS_RYUK_DISABLED'] ??= 'true';
}
