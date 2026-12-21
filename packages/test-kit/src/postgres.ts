// Lavin database in a Testcontainers PostgreSQL, bootstrapped like infra/compose/postgres/init:
// owner role lavin_migrator (DDL), runtime role lavin_app (DML), extensions. Not migrated: the
// caller runs `migrate()` so test-kit does not depend on @lavin/db-migrate (which uses test-kit).
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { freePort, startOnFreePorts } from './docker.ts';

export const POSTGRES_IMAGE =
  'pgvector/pgvector:0.8.7-pg16@sha256:484e838076e04939d27d3e176e91c86eea96236126023be8d3059761122e579f';
export const MIGRATIONS_DIR = resolve(import.meta.dirname, '../../../database/migrations');

export interface LavinDatabase {
  container: StartedPostgreSqlContainer;
  migrator: pg.ClientConfig;
  app: pg.ClientConfig;
}

/** `customize` adds server flags, volumes or a network (the backup agent test, T-413). */
export async function startLavinDatabase(
  customize: (container: PostgreSqlContainer) => PostgreSqlContainer = (container) => container,
): Promise<LavinDatabase> {
  const container = await startOnFreePorts(async () =>
    customize(
      new PostgreSqlContainer(POSTGRES_IMAGE).withExposedPorts({
        container: 5432,
        host: await freePort(),
      }),
    ).start(),
  );
  settleBeforeStop(container);
  const passwords = { migrator: secret(), app: secret() };
  await withClient({ connectionString: container.getConnectionUri() }, async (admin) => {
    await admin.query(`CREATE ROLE lavin_migrator LOGIN PASSWORD '${passwords.migrator}'`);
    await admin.query(`CREATE ROLE lavin_app LOGIN PASSWORD '${passwords.app}'`);
    await admin.query('CREATE DATABASE lavin OWNER lavin_migrator');
  });
  const lavinAdmin = container.getConnectionUri().replace(/\/[^/]+$/, '/lavin');
  await withClient({ connectionString: lavinAdmin }, (admin) =>
    admin.query(
      `CREATE EXTENSION pgcrypto; CREATE EXTENSION vector;
       REVOKE ALL ON DATABASE lavin FROM PUBLIC; GRANT CONNECT ON DATABASE lavin TO lavin_app`,
    ),
  );
  const connection = { host: container.getHost(), port: container.getPort(), database: 'lavin' };
  return {
    container,
    migrator: { ...connection, user: 'lavin_migrator', password: passwords.migrator },
    app: { ...connection, user: 'lavin_app', password: passwords.app },
  };
}

/**
 * pg-pool resolves `end()` before its sockets close; stopping the container in that gap kills a
 * closing connection (57P01), which vitest reports as an unhandled error and fails the run. So stop
 * waits, at most 5 s, until the server holds no Lavin session.
 */
function settleBeforeStop(container: StartedPostgreSqlContainer) {
  const stop = container.stop.bind(container);
  const admin = { connectionString: container.getConnectionUri() };
  container.stop = async (options) => {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline && (await lavinSessions(admin)) > 0) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return stop(options);
  };
}

async function lavinSessions(admin: pg.ClientConfig) {
  const sql = `SELECT count(*)::int AS open FROM pg_stat_activity
                WHERE usename IN ('lavin_app', 'lavin_migrator')`;
  try {
    return await withClient(admin, async (client) => {
      const { rows } = await client.query<{ open: number }>(sql);
      return rows[0]?.open ?? 0;
    });
  } catch {
    return 0; // the server is already down (chaos tests stop it themselves)
  }
}

/** Opens a client, runs `work`, always closes the client. */
export async function withClient<T>(
  config: pg.ClientConfig,
  work: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client(config);
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

function secret(): string {
  return randomBytes(16).toString('hex');
}
