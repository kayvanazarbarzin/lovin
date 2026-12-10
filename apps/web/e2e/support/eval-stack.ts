// Backend of the EVAL browser test (T-410): a migrated Lavin DB with the real permission matrix,
// the Core API in-process with the eval module (real Keycloak user tokens), and the eval-service
// runner stepping in-process every 500 ms with its judges answered by a stand-in AI gateway (every
// verdict 5, as in the API's eval tests): a fixture run needs no model.
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { evalRoutes } from '@lavin/api';
import { runnerStep, type RunnerDeps } from '@lavin/eval-service';
import pg from 'pg';
import { startApi, startDatabase } from './api-stack.ts';

const VERDICT = '{"score": 5, "reason": "خوب", "flags": []}';

function startJudge() {
  const server: Server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(`event: delta\ndata: ${JSON.stringify({ text: VERDICT })}\n\n`);
      const done = {
        trace_id: randomUUID(),
        model_version: 'stub',
        input_tokens: 7,
        output_tokens: 3,
      };
      response.end(`event: done\ndata: ${JSON.stringify(done)}\n\n`);
    });
  });
  return new Promise<{ server: Server; url: string }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }),
    ),
  );
}

/** Steps the runner until idle every 500 ms, one pass at a time (as lavin-eval-service does). */
function runnerLoop(deps: RunnerDeps) {
  let running = false;
  const drain = async () => {
    while ((await runnerStep(deps)) !== 'idle');
  };
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void drain()
      .catch(() => undefined)
      .finally(() => (running = false));
  }, 500);
  return () => clearInterval(timer);
}

export async function startEvalStack(keycloakUrl: string) {
  const database = await startDatabase();
  const pool = new pg.Pool({ ...database.app, max: 8 });
  const judge = await startJudge();
  const api = await startApi(pool, keycloakUrl, (audit) => [evalRoutes({ pool, audit })]);
  const gateway = { url: judge.url, token: async () => 'token' };
  const stopRunner = runnerLoop({ pool, api: null, gateway, leaseSeconds: 30 });
  const stop = async () => {
    stopRunner();
    await api.app.close();
    await new Promise((resolve) => judge.server.close(resolve));
    await pool.end();
    await database.container.stop();
  };
  return { pool, apiUrl: api.url, stop };
}
