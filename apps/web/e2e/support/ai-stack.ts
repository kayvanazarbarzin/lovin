// Backend of the AI browser test (T-310): migrated Lavin DB with the settings catalog, SeaweedFS for
// knowledge files, the real AI gateway on real Ollama (OLLAMA_URL, default 127.0.0.1:11434; service
// tokens of a test issuer) and the Core API in-process (real Keycloak user tokens) with the AI,
// knowledge, settings, tasks and inbox routes. A loop ingests pending knowledge documents as
// apps/worker does; every API answer is recorded so the test can check what the BFF was told.
import { randomBytes, randomUUID } from 'node:crypto';
import { buildServer, ollamaDriver, serviceTokenVerifier } from '@lavin/ai-gateway';
import {
  aiRoutes,
  gatewayEmbedder,
  inboxRoutes,
  ingestPendingDocuments,
  knowledgeRoutes,
  settingsRoutes,
  tasksRoutes,
  type buildApp,
  type IngestDeps,
} from '@lavin/api';
import { objectStore } from '@lavin/files';
import { CATALOG, kekFromBytes, syncDefinitions } from '@lavin/settings';
import { createTestIssuer, startSeaweed } from '@lavin/test-kit';
import pg from 'pg';
import { startApi, startDatabase } from './api-stack.ts';
import { receive, type Inbound } from './inbox-stack.ts';

const OLLAMA = process.env['OLLAMA_URL'] ?? 'http://127.0.0.1:11434';
type Module = NonNullable<Parameters<typeof buildApp>[0]['modules']>[number];
const noEngine = { complete: () => Promise.reject(new Error('no BPM engine in this test')) };
// The EVAL gate (T-406) and runs are tested in the API (eval-gate, E2E-04); this UI test covers the
// two-person rule only, so activation passes a gate stand-in and no run can be started here.
const passingGate = async () => ({ passed: true as const, runId: randomUUID() });
const noEvalRuns = async () => ({ status: 404, code: 'NOT_FOUND' });

export interface Answer {
  method: string;
  url: string;
  status: number;
}
export type AiStack = Awaited<ReturnType<typeof startAiStack>>;

async function startGateway(pool: pg.Pool, tenantId: string) {
  const issuer = await createTestIssuer();
  const gateway = buildServer({
    pool,
    verify: serviceTokenVerifier(
      { issuer: issuer.issuer, jwksUrl: 'http://unused.test' },
      async () => issuer.publicKey,
    ),
    ollama: ollamaDriver({ baseUrl: OLLAMA }),
  });
  const url = await gateway.listen({ host: '127.0.0.1', port: 0 });
  const token = () =>
    issuer.token('service-account-lavin-api-service', {
      tenant_id: tenantId,
      azp: 'lavin-api-service',
      principal_type: 'service',
    });
  return { gateway, client: { url, token } };
}

/** Ingests pending documents every second, one run at a time. */
function ingestLoop(deps: IngestDeps) {
  let running = false;
  const drain = async () => {
    while (await ingestPendingDocuments(deps));
  };
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void drain()
      .catch(() => undefined)
      .finally(() => (running = false));
  }, 1_000);
  return () => clearInterval(timer);
}

/** The modules in one child context whose responses are all recorded. */
function recorded(answers: Answer[], modules: Module[]): Module {
  return async (app) => {
    app.addHook('onResponse', async (request, reply) => {
      answers.push({ method: request.method, url: request.url, status: reply.statusCode });
    });
    for (const module of modules) await app.register(module);
  };
}

async function startStorage() {
  const seaweed = await startSeaweed();
  const store = objectStore({ ...seaweed, bucket: 'lavin-files' });
  await store.ensureBucket();
  return { seaweed, store };
}

export async function startAiStack(keycloakUrl: string, tenantId: string) {
  const [database, { seaweed, store }] = await Promise.all([startDatabase(), startStorage()]);
  const pool = new pg.Pool({ ...database.app, max: 8 });
  await syncDefinitions(pool, CATALOG);
  const { gateway, client } = await startGateway(pool, tenantId);
  const embed = gatewayEmbedder(client);
  const answers: Answer[] = [];
  const api = await startApi(pool, keycloakUrl, (audit) => [
    recorded(answers, [
      aiRoutes({
        pool,
        audit,
        gateway: client,
        activationGate: passingGate,
        startEvalRun: noEvalRuns,
      }),
      knowledgeRoutes({ pool, audit, files: { store, clamd: null }, embed }),
      settingsRoutes({ pool, audit, definitions: CATALOG, kek: kekFromBytes(randomBytes(32)) }),
      tasksRoutes({ pool, audit, engine: noEngine }),
      inboxRoutes({ pool, audit }),
    ]),
  ]);
  const stopIngest = ingestLoop({ pool, tenantId, store, embed });
  const stop = async () => {
    stopIngest();
    await Promise.all([api.app.close(), gateway.close()]);
    await pool.end();
    await Promise.all([database.container.stop(), seaweed.stop()]);
  };
  return {
    pool,
    apiUrl: api.url,
    answers,
    receive: (input: Inbound) => receive(pool, input),
    stop,
  };
}
