// Lavin database in a Testcontainers PostgreSQL, bootstrapped like infra/compose/postgres/init:
// owner role lavin_migrator (DDL), runtime role lavin_app (DML), extensions. Not migrated: the
// caller runs `migrate()` so test-kit does not depend on @lavin/db-migrate (which uses test-kit).
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { freePort } from './docker.ts';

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
  const container = await customize(
    new PostgreSqlContainer(POSTGRES_IMAGE).withExposedPorts({
      container: 5432,
      host: await freePort(),
    }),
  ).start();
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
