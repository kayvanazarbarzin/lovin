// @integration — AT-09 hybrid retrieval (T-305) on migrated PostgreSQL + pgvector and the real AI
// gateway over Ollama (bge-m3 pulled; OLLAMA_URL, default http://127.0.0.1:11434). Chunks are
// written directly (ingestion has its own test); the recall check uses the T-024 bench contexts.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { buildServer, ollamaDriver, serviceTokenVerifier } from '@lavin/ai-gateway';
import { AuthzDeniedError, loadAccess, parseMatrix, seedMatrix, type Access } from '@lavin/authz';
import { normalizePersian } from '@lavin/i18n';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type TestPerson,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrate } from '../../../../../tools/db-migrate/src/index.ts';
import { buildApp } from '../../app.ts';
import { createTokenVerifier } from '../../auth.ts';
import { createAuditStore } from '../audit/index.ts';
import {
  gatewayEmbedder,
  knowledgeRoutes,
  retrieve,
  type Embed,
  type RetrieveOptions,
} from './index.ts';

disableRyukOnWindows();
const OLLAMA = process.env['OLLAMA_URL'] ?? 'http://127.0.0.1:11434';
const SECRET = 'کد تخفیف محرمانه تیم ب برای مشتریان ویژه عبارت زمرد۴۲۷ است و نباید به بیرون برود.';
const issuer = await createTestIssuer();
const tenant = randomUUID();
const otherTenant = randomUUID();
const ids = {
  unitOne: randomUUID(),
  unitTwo: randomUUID(),
  teamA: randomUUID(),
  teamB: randomUUID(),
};
let db: Awaited<ReturnType<typeof startLavinDatabase>>;
let pool: pg.Pool;
let gateway: FastifyInstance;
let app: FastifyInstance;
let embed: Embed;
const people: Record<'agentA' | 'agentB' | 'supervisorA', TestPerson> = {} as never;
const docs: Record<string, string> = {};
interface BenchQuestion {
  context: string;
  question: string;
}

interface Doc {
  tenantId?: string;
  title: string;
  content: string;
  classification?: string;
  acl?: { type: 'tenant' | 'team' | 'business_unit'; ids: string[] };
}

async function addDocument(doc: Doc) {
  const content = normalizePersian(doc.content);
  const [vector] = await embed([content]);
  const { rows } = await pool.query<{ id: string }>(
    `WITH d AS (
       INSERT INTO know.document (tenant_id, title, source_type, classification, acl_scope_type,
                                  acl_scope_ids, status)
       VALUES ($1, $2, 'upload', $3, $4, $5, 'indexed') RETURNING *)
     INSERT INTO know.chunk (tenant_id, document_id, doc_version, chunk_index, content, tsv,
                             embedding, classification, acl_scope_type, acl_scope_ids)
     SELECT tenant_id, id, version, 0, $6, to_tsvector('simple', $6), $7::vector, classification,
            acl_scope_type, acl_scope_ids FROM d
     RETURNING document_id AS id`,
    [
      doc.tenantId ?? tenant,
      doc.title,
      doc.classification ?? 'internal',
      doc.acl?.type ?? 'tenant',
      doc.acl?.ids ?? [],
      content,
      JSON.stringify(vector),
    ],
  );
  const id = rows[0]?.id;
  if (!id) throw new Error('document not created');
  return id;
}

async function prepareOrg() {
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(db.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  pool = new pg.Pool(db.app);
  for (const [id, slug] of [
    [tenant, 'rag'],
    [otherTenant, 'other'],
  ])
    await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, $2, 'دانش')", [
      id,
      slug,
    ]);
  for (const [id, name] of [
    [ids.unitOne, 'یک'],
    [ids.unitTwo, 'دو'],
  ])
    await pool.query('INSERT INTO orgs.business_unit (id, tenant_id, name) VALUES ($1, $2, $3)', [
      id,
      tenant,
      name,
    ]);
  for (const [id, name] of [
    [ids.teamA, 'الف'],
    [ids.teamB, 'ب'],
  ])
    await pool.query(
      'INSERT INTO orgs.team (id, tenant_id, business_unit_id, name) VALUES ($1, $2, $3, $4)',
      [id, tenant, ids.unitOne, name],
    );
  const person = (role: string, team: string) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      teams: [team],
      businessUnitId: ids.unitOne,
    });
  people.agentA = await person('support_agent', ids.teamA);
  people.agentB = await person('support_agent', ids.teamB);
  people.supervisorA = await person('support_supervisor', ids.teamA);
}

async function startGateway() {
  gateway = buildServer({
    pool,
    verify: serviceTokenVerifier(
      { issuer: issuer.issuer, jwksUrl: 'http://unused.test' },
      async () => issuer.publicKey,
    ),
    ollama: ollamaDriver({ baseUrl: OLLAMA }),
  });
  const url = await gateway.listen({ host: '127.0.0.1', port: 0 });
  const token = () =>
    issuer.token('service-account-lavin-worker', {
      tenant_id: tenant,
      azp: 'lavin-worker',
      principal_type: 'service',
    });
  return gatewayEmbedder({ url, token });
}

async function loadBench() {
  const file = resolve(MIGRATIONS_DIR, '../../services/ai-gateway/bench/fa-questions.json');
  return JSON.parse(await readFile(file, 'utf8')) as BenchQuestion[];
}

let bench: BenchQuestion[];
const contextDocs = new Map<string, string>();

beforeAll(async () => {
  db = await startLavinDatabase();
  await prepareOrg();
  embed = await startGateway();
  bench = await loadBench();
  for (const context of new Set(bench.map((q) => q.context)))
    contextDocs.set(context, await addDocument({ title: 'bench', content: context }));
  docs['secret'] = await addDocument({
    title: 'محرمانه تیم ب',
    content: SECRET,
    classification: 'confidential',
    acl: { type: 'team', ids: [ids.teamB] },
  });
  docs['restricted'] = await addDocument({
    title: 'restricted',
    content: SECRET,
    classification: 'restricted',
  });
  docs['foreign'] = await addDocument({
    tenantId: otherTenant,
    title: 'tenant 2',
    content: SECRET,
  });
  docs['unitTwo'] = await addDocument({
    title: 'واحد دو',
    content: SECRET,
    acl: { type: 'business_unit', ids: [ids.unitTwo] },
  });
  docs['unitOne'] = await addDocument({
    title: 'واحد یک',
    content: 'زمرد۴۲۷ نام پروژه مشترک واحد یک است.',
    acl: { type: 'business_unit', ids: [ids.unitOne] },
  });
  docs['public'] = await addDocument({
    title: 'عمومی',
    content: 'ساعت کاری پشتیبانی شنبه تا چهارشنبه از ۸ تا ۱۷ است.',
    classification: 'public',
  });
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [knowledgeRoutes({ pool, audit, files: null, embed })],
  });
}, 600_000);

afterAll(async () => {
  await Promise.all([app?.close(), gateway?.close()]);
  await pool?.end();
  await db?.container.stop();
}, 120_000);

const accessOf = (person: TestPerson) =>
  loadAccess(pool, { kind: 'user', subject: person.subject, tenantId: tenant, groups: [] });
const find = (access: Access, query: string, options: RetrieveOptions) =>
  retrieve({ pool, embed }, access, query, options);
const hidden = () => [docs['secret'], docs['restricted'], docs['foreign'], docs['unitTwo']];

it('AT-09: a team-B confidential document never reaches a team-A user (vector + FTS, k=1..20)', async () => {
  const access = await accessOf(people.agentA);
  for (const mode of ['vector', 'text', 'hybrid'] as const)
    for (let k = 1; k <= 20; k++) {
      const hits = await find(access, SECRET, { k, mode });
      for (const hit of hits) expect(hidden()).not.toContain(hit.document_id);
      // The ACL runs inside the candidate scan, so the visible chunks still fill every slot.
      if (mode !== 'text') expect(hits).toHaveLength(k);
    }
  const textHits = await find(access, SECRET, { k: 20, mode: 'text' });
  expect(textHits.map((hit) => hit.document_id)).toContain(docs['unitOne']);
}, 600_000);

it('AT-09: the team-B user gets the document as the best match on both paths', async () => {
  const access = await accessOf(people.agentB);
  for (const mode of ['vector', 'text', 'hybrid'] as const) {
    const [best] = await find(access, SECRET, { k: 1, mode });
    expect(best?.document_id).toBe(docs['secret']);
    expect(best?.doc_version).toBe(1);
  }
  const hits = await find(access, SECRET, { k: 20 });
  const found = hits.map((hit) => hit.document_id);
  for (const id of [docs['restricted'], docs['foreign'], docs['unitTwo']])
    expect(found).not.toContain(id);
}, 300_000);

it('service principals see only public tenant documents; no AI permission → denied', async () => {
  const service: Access = {
    tenantId: tenant,
    userId: null,
    teamIds: [],
    grants: { 'ai.chat.use': [[]] },
    redactions: {},
  };
  const hits = await find(service, 'ساعت کاری پشتیبانی', { k: 20 });
  expect(hits.map((hit) => hit.document_id)).toEqual([docs['public']]);
  await expect(find({ ...service, grants: {} }, 'ساعت کاری', {})).rejects.toBeInstanceOf(
    AuthzDeniedError,
  );
}, 120_000);

it('recall@3 on the 26-context bench set is at least 0.9', async () => {
  const access = await accessOf(people.agentA);
  let found = 0;
  for (const question of bench) {
    const hits = await find(access, question.question, { k: 3 });
    if (hits.some((hit) => hit.document_id === contextDocs.get(question.context))) found++;
  }
  const recall = found / bench.length;
  console.info(`recall@3 = ${recall.toFixed(2)} (${found}/${bench.length})`);
  expect(recall).toBeGreaterThanOrEqual(0.9);
}, 600_000);

it('GET /knowledge/search: knowledge viewers only, same ACL, citation fields', async () => {
  const url = `/api/v1/knowledge/search?q=${encodeURIComponent(SECRET)}&k=20`;
  const denied = await app.inject({ method: 'GET', url, headers: people.agentA.headers });
  expect(denied.statusCode).toBe(403);
  const response = await app.inject({ method: 'GET', url, headers: people.supervisorA.headers });
  expect(response.statusCode).toBe(200);
  const hits = response.json<{ document_id: string; chunk_id: string; doc_version: number }[]>();
  expect(hits).toHaveLength(20);
  for (const hit of hits) expect(hidden()).not.toContain(hit.document_id);
  expect(hits[0]).toMatchObject({ chunk_id: expect.any(String), doc_version: 1 });
  const invalid = await app.inject({
    method: 'GET',
    url: url + '&k=21',
    headers: people.supervisorA.headers,
  });
  expect(invalid.statusCode).toBe(400);
}, 120_000);
