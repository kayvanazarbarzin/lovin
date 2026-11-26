// Shared helpers for Testcontainers-based integration tests.
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';

/** Docker Desktop 29 on Windows ignores `HostPort: "0"`, so tests pick a free host port themselves. */
export async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  return port;
}

/**
 * Ryuk (the crash-cleanup sidecar) also needs a random host port, which Docker Desktop 29 on
 * Windows does not bind. Locally afterAll stops the containers; CI (Linux) keeps Ryuk on.
 * Call at module top, before the first container starts.
 */
export function disableRyukOnWindows(): void {
  if (process.platform === 'win32') process.env['TESTCONTAINERS_RYUK_DISABLED'] ??= 'true';
}
