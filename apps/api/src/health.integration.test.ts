// @integration — needs Docker. /health/ready against real PostgreSQL and NATS (compose images).
import { emptyAccess } from '@lavin/authz';
import { connect, type NatsConnection } from '@nats-io/transport-node';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { disableRyukOnWindows, freePort, startOnFreePorts } from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { databaseCheck, natsCheck } from './health.ts';
import { createAuditStore } from './modules/audit/index.ts';

disableRyukOnWindows();

const PG_IMAGE =
  'pgvector/pgvector:0.8.7-pg16@sha256:484e838076e04939d27d3e176e91c86eea96236126023be8d3059761122e579f';
const NATS_IMAGE =
  'nats:2.10.29-alpine@sha256:b83efabe3e7def1e0a4a31ec6e078999bb17c80363f881df35edc70fcb6bb927';

let postgres: StartedPostgreSqlContainer;
let natsServer: StartedTestContainer;
let pool: pg.Pool;
let nats: NatsConnection;
let app: FastifyInstance;

beforeAll(async () => {
  [postgres, natsServer] = await Promise.all([
    startOnFreePorts(async () =>
      new PostgreSqlContainer(PG_IMAGE)
        .withExposedPorts({ container: 5432, host: await freePort() })
        .start(),
    ),
    startOnFreePorts(async () =>
      new GenericContainer(NATS_IMAGE)
        .withCommand(['-js'])
        .withExposedPorts({ container: 4222, host: await freePort() })
        .withWaitStrategy(Wait.forLogMessage(/Server is ready/))
        .start(),
    ),
  ]);
  pool = new pg.Pool({
    connectionString: postgres.getConnectionUri(),
    connectionTimeoutMillis: 2_000,
  });
  nats = await connect({
    servers: `${natsServer.getHost()}:${natsServer.getMappedPort(4222)}`,
    maxReconnectAttempts: -1,
  });
  app = await buildApp({
    verifyToken: async () => ({ ok: false, reason: 'invalid' }),
    authorizer: { access: async (principal) => emptyAccess(principal.tenantId) },
    audit: createAuditStore(pool),
    readiness: { database: databaseCheck(pool), nats: natsCheck(nats) },
    issuer: 'http://keycloak.test/realms/lavin',
  });
});

afterAll(async () => {
  await app?.close();
  await nats?.close();
  await pool?.end();
  await postgres?.stop();
});

describe('/health', () => {
  it('live answers without any dependency', async () => {
    const response = await app.inject({ url: '/health/live' });
    expect(response.json()).toEqual({ status: 'ok' });
  });

  it('ready → 200 when PostgreSQL and NATS answer', async () => {
    const response = await app.inject({ url: '/health/ready' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok', checks: { database: 'up', nats: 'up' } });
  });

  it('ready → 503 naming NATS when the NATS server is down', async () => {
    await natsServer.stop();
    const response = await app.inject({ url: '/health/ready' });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      status: 'unavailable',
      checks: { database: 'up', nats: 'down' },
    });
  });
});
