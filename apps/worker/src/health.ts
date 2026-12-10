// Job health for `GET /health`: a job is failing after FAILURE_THRESHOLD consecutive failures.
// The response carries states and counters only, never error text (it may hold record values).
import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Outcome } from './loop.ts';

export const FAILURE_THRESHOLD = 3;

export interface JobHealth {
  failures: number;
  lastOkAt: string | null;
}

export type Health = ReturnType<typeof createHealth>;

export function createHealth(log: (job: string, error: unknown) => void) {
  const jobs = new Map<string, JobHealth>();
  return {
    reporter(job: string) {
      jobs.set(job, { failures: 0, lastOkAt: null });
      return (outcome: Outcome) => {
        const state = jobs.get(job) ?? { failures: 0, lastOkAt: null };
        if (outcome.ok) jobs.set(job, { failures: 0, lastOkAt: new Date().toISOString() });
        else {
          jobs.set(job, { ...state, failures: state.failures + 1 });
          log(job, outcome.error);
        }
      };
    },
    snapshot(extra: Record<string, boolean> = {}) {
      const failing = [...jobs.values()].some((job) => job.failures >= FAILURE_THRESHOLD);
      const down = Object.values(extra).some((up) => !up);
      return {
        status: failing || down ? ('unavailable' as const) : ('ok' as const),
        jobs: Object.fromEntries(jobs),
        checks: extra,
      };
    },
  };
}

export type PostRoute = (request: IncomingMessage, response: ServerResponse) => Promise<unknown>;

/** Serves `GET /health` (200 ok, 503 unavailable) and the given POST routes (Alertmanager's
 * `/alerts`, T-412); everything else is 404. */
export async function serveHealth(
  snapshot: () => ReturnType<Health['snapshot']> & { version?: string | null },
  listen: { host: string; port: number },
  posts: Record<string, PostRoute> = {},
): Promise<{ url: string; server: Server }> {
  const server = createServer((request, response) => {
    const post = request.method === 'POST' ? posts[request.url ?? ''] : undefined;
    if (post) {
      post(request, response).catch(() => response.headersSent || response.writeHead(500).end());
      return;
    }
    if (request.method !== 'GET' || request.url !== '/health') {
      response.writeHead(404).end();
      return;
    }
    const body = snapshot();
    response
      .writeHead(body.status === 'ok' ? 200 : 503, { 'content-type': 'application/json' })
      .end(JSON.stringify(body));
  });
  server.listen(listen.port, listen.host);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return { url: `http://${listen.host}:${port}/health`, server };
}
