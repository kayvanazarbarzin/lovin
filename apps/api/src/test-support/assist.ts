// Chat core test stack (T-306/T-307): migrated PostgreSQL + pgvector, the real AI gateway on real
// Ollama (OLLAMA_URL, default http://127.0.0.1:11434), a tenant with teams a/b, knowledge chunks
// written directly (ingestion has its own test), active prompts, and the API with the AI routes.
// API log lines are kept in `logs` so tests can check what was logged.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Writable } from 'node:stream';
import { buildServer, ollamaDriver, serviceTokenVerifier } from '@lavin/ai-gateway';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import { normalizePersian } from '@lavin/i18n';
import { CATALOG, isFeatureEnabled, syncDefinitions } from '@lavin/settings';
import {
  createPerson,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type TestIssuer,
  type TestPerson,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { migrate } from '../../../../tools/db-migrate/src/index.ts';
import { buildApp } from '../app.ts';
import { createTokenVerifier } from '../auth.ts';
import { aiRoutes } from '../modules/ai/index.ts';
import { createAuditStore } from '../modules/audit/index.ts';
import { promptActivationGate, startRun } from '../modules/eval/index.ts';
import { gatewayEmbedder } from '../modules/knowledge/index.ts';

const OLLAMA = process.env['OLLAMA_URL'] ?? 'http://127.0.0.1:11434';
type Embed = (texts: string[]) => Promise<number[][]>;

export interface AssistStack {
  db: Awaited<ReturnType<typeof startLavinDatabase>>;
  pool: pg.Pool;
  app: FastifyInstance;
  gateway: FastifyInstance;
  embed: Embed;
  tenant: string;
  teams: { a: string; b: string };
  person: (role: string, team: 'a' | 'b') => Promise<TestPerson>;
  logs: string[];
  stop: () => Promise<void>;
}

export interface Doc {
  title: string;
  content: string;
  classification: string;
  acl: { type: string; ids: string[] };
}

async function prepareOrg(db: AssistStack['db'], issuer: TestIssuer) {
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(db.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  const pool = new pg.Pool(db.app);
  const [tenant, unit] = [randomUUID(), randomUUID()];
  const teams = { a: randomUUID(), b: randomUUID() };
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'chat', 'گفتگو')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (id, tenant_id, name) VALUES ($1, $2, 'یک')", [
    unit,
    tenant,
  ]);
  for (const [name, id] of Object.entries(teams))
    await pool.query(
      'INSERT INTO orgs.team (id, tenant_id, business_unit_id, name) VALUES ($1, $2, $3, $4)',
      [id, tenant, unit, name],
    );
  const person = (role: string, team: 'a' | 'b') =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      teams: [teams[team]],
      businessUnitId: unit,
    });
  return { pool, tenant, teams, person };
}

/** The real AI gateway on local Ollama for one tenant, with a service token for the API. */
export async function startAiGateway(pool: pg.Pool, issuer: TestIssuer, tenant: string) {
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
      tenant_id: tenant,
      azp: 'lavin-api-service',
      principal_type: 'service',
    });
  return { gateway, client: { url, token } };
}

type Modules = NonNullable<Parameters<typeof buildApp>[0]['modules']>;
/** Other API modules the test needs (e.g. targets of agent tools), built on the stack's pool. */
type ExtraModules = (deps: {
  pool: pg.Pool;
  audit: ReturnType<typeof createAuditStore>;
  gateway: { url: string; token: () => Promise<string> };
}) => Modules;

function captureLogs() {
  const logs: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      logs.push(chunk.toString('utf8'));
      done();
    },
  });
  return { logs, stream };
}

export async function startAssistStack(
  issuer: TestIssuer,
  extra: ExtraModules = () => [],
): Promise<AssistStack> {
  const db = await startLavinDatabase();
  const org = await prepareOrg(db, issuer);
  await syncDefinitions(org.pool, CATALOG); // feature flags are settings rows (T-501)
  const { gateway, client } = await startAiGateway(org.pool, issuer, org.tenant);
  const audit = createAuditStore(org.pool);
  const { logs, stream } = captureLogs();
  const app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(org.pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    features: { enabled: (tenantId, key) => isFeatureEnabled(org.pool, tenantId, key) },
    logger: { level: 'info', stream },
    modules: [
      aiRoutes({
        pool: org.pool,
        audit,
        gateway: client,
        activationGate: promptActivationGate,
        startEvalRun: startRun,
      }),
      ...extra({ pool: org.pool, audit, gateway: client }),
    ],
  });
  const stop = async () => {
    await Promise.all([app.close(), gateway.close()]);
    await org.pool.end();
    await db.container.stop();
  };
  return { ...org, db, app, gateway, embed: gatewayEmbedder(client), logs, stop };
}

/** One indexed document with one chunk (embedded through the gateway). */
export async function addDocument(stack: AssistStack, doc: Doc) {
  const { title, content, classification, acl } = doc;
  const text = normalizePersian(content);
  const [vector] = await stack.embed([text]);
  const { rows } = await stack.pool.query<{ id: string }>(
    `WITH d AS (
       INSERT INTO know.document (tenant_id, title, source_type, classification, acl_scope_type,
                                  acl_scope_ids, status)
       VALUES ($1, $2, 'upload', $3, $4, $5, 'indexed') RETURNING *)
     INSERT INTO know.chunk (tenant_id, document_id, doc_version, chunk_index, content, tsv,
                             embedding, classification, acl_scope_type, acl_scope_ids)
     SELECT tenant_id, id, version, 0, $6, to_tsvector('simple', $6), $7::vector, classification,
            acl_scope_type, acl_scope_ids FROM d
     RETURNING document_id AS id`,
    [stack.tenant, title, classification, acl.type, acl.ids, text, JSON.stringify(vector)],
  );
  return rows[0]?.id ?? '';
}

/** Makes `body` the active version of prompt `key`; returns the version id. */
export async function activatePrompt(
  stack: Pick<AssistStack, 'pool' | 'tenant'>,
  key: string,
  body: string,
) {
  await stack.pool.query(
    "UPDATE aiml.prompt_version SET status = 'retired' WHERE tenant_id = $1 AND prompt_key = $2",
    [stack.tenant, key],
  );
  const { rows } = await stack.pool.query<{ id: string }>(
    `INSERT INTO aiml.prompt_version
       (tenant_id, prompt_key, version, body, model_ref, params, status, created_by, approved_by)
     SELECT $1, $2, coalesce(max(version), 0) + 1, $3, 'chat', '{"max_tokens":120,"temperature":0}',
            'active', $4, $5
       FROM aiml.prompt_version WHERE tenant_id = $1 AND prompt_key = $2
     RETURNING id`,
    [stack.tenant, key, body, randomUUID(), randomUUID()],
  );
  return rows[0]?.id ?? '';
}

export const postAs = (stack: AssistStack) => (url: string, person: TestPerson, payload: object) =>
  stack.app.inject({ method: 'POST', url: `/api/v1${url}`, headers: person.headers, payload });

export const traceOf = async (stack: AssistStack, id: string) =>
  (await stack.pool.query('SELECT * FROM aiml.response_trace WHERE id = $1', [id])).rows[0];
