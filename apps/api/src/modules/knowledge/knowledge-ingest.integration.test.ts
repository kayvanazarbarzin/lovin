// @integration — knowledge upload and ingestion (T-304) on migrated PostgreSQL, SeaweedFS and the
// real AI gateway over Ollama (bge-m3 pulled; OLLAMA_URL, default http://127.0.0.1:11434).
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { buildServer, ollamaDriver, serviceTokenVerifier } from '@lavin/ai-gateway';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import { objectStore, type ObjectStore } from '@lavin/files';
import { CATALOG, syncDefinitions } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  startSeaweed,
  withClient,
  type TestPerson,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrate } from '../../../../../tools/db-migrate/src/index.ts';
import { buildApp } from '../../app.ts';
import { createTokenVerifier } from '../../auth.ts';
import { sampleDocx, samplePdf } from '../../test-support/knowledge-files.ts';
import { createAuditStore } from '../audit/index.ts';
import {
  gatewayEmbedder,
  ingestPendingDocuments,
  knowledgeRoutes,
  type IngestDeps,
} from './index.ts';

disableRyukOnWindows();
const OLLAMA = process.env['OLLAMA_URL'] ?? 'http://127.0.0.1:11434';
const issuer = await createTestIssuer();
const tenant = randomUUID();
const path = '/api/v1/knowledge/documents';
let db: Awaited<ReturnType<typeof startLavinDatabase>>;
let seaweed: Awaited<ReturnType<typeof startSeaweed>>;
let pool: pg.Pool;
let app: FastifyInstance;
let gateway: FastifyInstance;
let store: ObjectStore;
let ingest: IngestDeps;
let admin: TestPerson;
let marketer: TestPerson;

async function prepareDatabase() {
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(db.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  pool = new pg.Pool(db.app);
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'kb', 'دانش')", [tenant]);
  await syncDefinitions(pool, CATALOG);
  admin = await createPerson(pool, issuer, { tenantId: tenant, role: 'ai_admin' });
  marketer = await createPerson(pool, issuer, { tenantId: tenant, role: 'marketing_manager' });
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

beforeAll(async () => {
  [db, seaweed] = await Promise.all([startLavinDatabase(), startSeaweed()]);
  await prepareDatabase();
  store = objectStore({ ...seaweed, bucket: 'lavin-files' });
  await store.ensureBucket();
  ingest = { pool, tenantId: tenant, store, embed: await startGateway() };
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
    modules: [knowledgeRoutes({ pool, audit, files: { store, clamd: null } })],
  });
});

afterAll(async () => {
  await Promise.all([app?.close(), gateway?.close()]);
  await pool?.end();
  await Promise.all([db?.container.stop(), seaweed?.stop()]);
}, 120_000);

type Document = { id: string; version: number; status: string; failure_reason: string | null };

async function upload(
  who: TestPerson,
  file: { type: string; body: Buffer | string; title?: string },
) {
  const title = encodeURIComponent(file.title ?? 'سند');
  return app.inject({
    method: 'POST',
    url: `${path}?title=${title}`,
    headers: { ...who.headers, 'content-type': file.type },
    payload: file.body,
  });
}

async function drain() {
  while (await ingestPendingDocuments(ingest)) {
    // a full batch was processed; take the next one
  }
}

const document = async (id: string) =>
  (
    await app.inject({ method: 'GET', url: `${path}/${id}`, headers: admin.headers })
  ).json<Document>();

async function chunks(id: string) {
  const { rows } = await pool.query<{
    doc_version: number;
    content: string;
    dims: number;
    tsv: string;
  }>(
    `SELECT doc_version, content, vector_dims(embedding) AS dims, tsv::text AS tsv
       FROM know.chunk WHERE document_id = $1 ORDER BY chunk_index`,
    [id],
  );
  return rows;
}

const files = {
  pdf: { type: 'application/pdf', body: samplePdf('Lavin warranty covers two years of service.') },
  docx: {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    body: sampleDocx(['ضمانت محصول لاوین دو سال است.', 'پشتیبانی تلفنی هر روز پاسخ می‌دهد.']),
  },
  md: { type: 'text/markdown', body: '# راهنما\n\nقيمت **اشتراك** سالانه ۱۲ میلیون تومان است.' },
  html: {
    type: 'text/html',
    body: '<html><script>alert(1)</script><body><h1>سیاست بازگشت</h1><p>تا ۷ روز&nbsp;امکان بازگشت کالا هست.</p></body></html>',
  },
  csv: { type: 'text/csv', body: 'محصول,قیمت\nلاوین پایه,۵۰۰\nلاوین حرفه‌ای,۹۰۰' },
};

it('indexes each of the five formats with chunks, tsv and 1024-dimension embeddings', async () => {
  const ids: Record<string, string> = {};
  for (const [name, file] of Object.entries(files)) {
    const response = await upload(admin, { ...file, title: name });
    expect(response.statusCode, name).toBe(201);
    expect(response.json()).toMatchObject({ status: 'pending', version: 1, file_type: name });
    ids[name] = response.json<Document>().id;
  }
  await drain();
  for (const [name, id] of Object.entries(ids)) {
    expect(await document(id), name).toMatchObject({ status: 'indexed', failure_reason: null });
    const rows = await chunks(id);
    expect(rows.length, name).toBeGreaterThan(0);
    expect(
      rows.every((row) => row.dims === 1024 && row.tsv.length > 0),
      name,
    ).toBe(true);
  }
  const text = async (name: string) =>
    (await chunks(ids[name] as string)).map((row) => row.content).join('\n');
  expect(await text('pdf')).toContain('warranty covers two years');
  expect(await text('docx')).toContain('پشتیبانی تلفنی');
  expect(await text('md')).toBe('راهنما\n\nقیمت اشتراک سالانه 12 میلیون تومان است.');
  expect(await text('html')).not.toContain('alert');
  expect(await text('csv')).toContain('لاوین پایه | 500');
  // five documents through the real embedding model: seconds on a busy machine
}, 60_000);

it('marks a malformed file failed with its reason and no chunks; refuses a mislabeled one', async () => {
  const broken = await upload(admin, {
    type: 'application/pdf',
    body: '%PDF-1.4 not really a pdf',
  });
  await drain();
  expect(await document(broken.json<Document>().id)).toMatchObject({
    status: 'failed',
    failure_reason: 'unreadable_pdf',
  });
  expect(await chunks(broken.json<Document>().id)).toHaveLength(0);
  const mislabeled = await upload(admin, { type: 'application/pdf', body: 'plain text' });
  expect(mislabeled.statusCode).toBe(415);
});

it('bumps the version on re-upload and drops the old chunks', async () => {
  const first = await upload(admin, { type: 'text/markdown', body: 'نسخهٔ قدیمی سند' });
  const id = first.json<Document>().id;
  await drain();
  const second = await app.inject({
    method: 'POST',
    url: `${path}/${id}/versions`,
    headers: { ...admin.headers, 'content-type': 'text/markdown' },
    payload: 'نسخهٔ جدید سند',
  });
  expect(second.json()).toMatchObject({ version: 2, status: 'pending' });
  await drain();
  expect(await document(id)).toMatchObject({ version: 2, status: 'indexed' });
  const rows = await chunks(id);
  expect(rows.map((row) => [row.doc_version, row.content])).toEqual([[2, 'نسخهٔ جدید سند']]);
});

it('indexes a document once when the worker stops mid-job and two runs overlap', async () => {
  const created = await upload(admin, { type: 'text/csv', body: 'کد,شرح\nA1,کالای اول' });
  const id = created.json<Document>().id;
  const crashed = { ...ingest, embed: () => Promise.reject(new Error('worker stopped')) };
  await expect(ingestPendingDocuments(crashed)).rejects.toThrow('worker stopped');
  expect(await document(id)).toMatchObject({ status: 'pending' });
  await Promise.all([ingestPendingDocuments(ingest), ingestPendingDocuments(ingest)]);
  expect(await document(id)).toMatchObject({ status: 'indexed' });
  expect(await chunks(id)).toHaveLength(1);
  const indexed = await pool.query(
    `SELECT count(*)::int AS n FROM logs.audit_event WHERE entity_id = $1 AND action = 'ai.knowledge.indexed'`,
    [id],
  );
  expect(indexed.rows[0].n).toBe(1);
});

it('deletes only with ai.knowledge.delete; the delete removes chunks and is audited', async () => {
  const created = await upload(admin, { type: 'text/markdown', body: 'سند حذف‌شدنی' });
  const id = created.json<Document>().id;
  await drain();
  const refused = await app.inject({
    method: 'DELETE',
    url: `${path}/${id}`,
    headers: marketer.headers,
  });
  expect(refused.statusCode).toBe(403);
  const deleted = await app.inject({
    method: 'DELETE',
    url: `${path}/${id}`,
    headers: admin.headers,
  });
  expect(deleted.statusCode).toBe(204);
  expect(await chunks(id)).toHaveLength(0);
  const audit = await pool.query(
    `SELECT outcome FROM logs.audit_event WHERE entity_id = $1 AND action = 'ai.knowledge.delete'`,
    [id],
  );
  // the refused attempt is audited as denied, the delete itself as success
  expect(audit.rows.map((row) => row.outcome).sort()).toEqual(['denied', 'success']);
});
