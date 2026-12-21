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

// A port is free only until someone binds it: two containers starting side by side could be
// handed the same one before either binds it, so this process never hands a port out twice.
const handedOut = new Set<number>();

/** Docker Desktop 29 on Windows ignores `HostPort: "0"`, so tests pick a free host port themselves. */
export async function freePort(): Promise<number> {
  for (;;) {
    const port = await anyFreePort();
    if (FETCH_BLOCKED.has(port) || handedOut.has(port)) continue;
    handedOut.add(port);
    return port;
  }
}

// Docker's answers when a host port was taken between freePort() and the container's start (by
// another test worker, or by Docker itself for a container without a fixed host port).
const PORT_TAKEN = /port is already allocated|address already in use/u;
const START_ATTEMPTS = 3;

/**
 * Starts a container whose host ports come from freePort(); `start` must call freePort() itself,
 * so each new attempt asks for new ports after Docker refused a taken one.
 */
export async function startOnFreePorts<T>(start: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await start();
    } catch (error) {
      const taken = error instanceof Error && PORT_TAKEN.test(error.message);
      if (!taken || attempt === START_ATTEMPTS) throw error;
    }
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
