// @integration — T-018: one request is traceable web → api → DB → outbox → consumer by its
// correlation id. The web hop does what apps/web `apiFetch` does; spans are captured in memory.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import { handleOnce, type EventEnvelope } from '@lavin/events';
import { correlationId, observed, traceHeaders } from '@lavin/observability';
import { startTelemetry, stopTelemetry } from '@lavin/observability/sdk';
import { CATALOG, kekFromBytes, syncDefinitions } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { settingsRoutes } from './modules/settings/index.ts';

type Ended = {
  name: string;
  attributes: Record<string, unknown>;
  spanContext(): { traceId: string };
  parentSpanContext?: { traceId: string; spanId: string };
};
const spans: Ended[] = [];
const collector = {
  onStart() {},
  onEnd(span: Ended) {
    spans.push(span);
  },
  forceFlush: async () => {},
  shutdown: async () => {},
};

disableRyukOnWindows();
const tenant = randomUUID();
const issuer = await createTestIssuer();
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;

beforeAll(async () => {
  process.env['OTEL_METRICS_EXPORTER'] = 'none';
  process.env['OTEL_LOGS_EXPORTER'] = 'none';
  startTelemetry('lavin-api-test', { spanProcessors: [collector as never] });
  database = await startLavinDatabase();
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  pool = new pg.Pool(database.app);
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'one', 'یک')", [tenant]);
  await syncDefinitions(pool, CATALOG);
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
    modules: [
      settingsRoutes({ pool, audit, kek: kekFromBytes(Buffer.alloc(32, 7)), definitions: CATALOG }),
    ],
  });
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await database?.container.stop();
  await stopTelemetry();
});

it('follows one setting change from the web hop to the outbox consumer', async () => {
  const admin = await createPerson(pool, issuer, { tenantId: tenant, role: 'system_admin' });
  const id = correlationId();
  const response = await observed('web.api', id, () =>
    app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/org.locale',
      payload: { value: 'en' },
      headers: { ...admin.headers, ...traceHeaders(), 'x-correlation-id': id, 'if-match': '"0"' },
    }),
  );
  expect(response.statusCode).toBe(200);
  expect(response.headers['x-correlation-id']).toBe(id);

  const { rows } = await pool.query<Record<string, unknown>>(
    "SELECT * FROM evnt.outbox WHERE tenant_id = $1 AND event_type = 'setting.changed.v1'",
    [tenant],
  );
  const [row] = rows;
  expect(rows).toHaveLength(1);
  if (!row) return;
  expect(row['correlation_id']).toBe(id);
  const event = {
    ...row,
    event_id: row['id'],
    occurred_at: (row['occurred_at'] as Date).toISOString(),
  } as unknown as EventEnvelope;
  let consumed = '';
  await handleOnce(
    {
      pool,
      consumer: 'trace-test',
      handler: async (delivered) => void (consumed = delivered.correlation_id),
    },
    event,
  );
  expect(consumed).toBe(id);

  const traced = spans.filter((span) => span.attributes['lavin.correlation_id'] === id);
  const names = new Set(traced.map((span) => span.name));
  for (const stage of [
    'web.api',
    'api.request',
    'db.transaction',
    'outbox.write',
    'consumer.process',
  ])
    expect(names, stage).toContain(stage);
  // web → api → DB → outbox share one W3C trace (traceparent crosses the HTTP hop).
  const traceOf = (name: string) =>
    traced.find((span) => span.name === name)?.spanContext().traceId;
  const webTrace = traceOf('web.api');
  expect(webTrace).toMatch(/^[\da-f]{32}$/);
  const request = traced.find((span) => span.name === 'api.request');
  expect(request?.parentSpanContext?.traceId).toBe(webTrace);
  for (const stage of ['api.request', 'db.transaction', 'outbox.write'])
    expect(traceOf(stage), stage).toBe(webTrace);
});
