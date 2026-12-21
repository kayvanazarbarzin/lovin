// Flowable 7.2 REST with Lavin's outbox listener (image built from infra/compose/flowable) and its
// own PostgreSQL, on a Testcontainers network. Callers build the REST client from `rest`.
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import pg from 'pg';
import { GenericContainer, Wait, type StartedNetwork } from 'testcontainers';
import { freePort, startOnFreePorts } from './docker.ts';

const POSTGRES =
  'pgvector/pgvector:0.8.7-pg16@sha256:484e838076e04939d27d3e176e91c86eea96236126023be8d3059761122e579f';
const IMAGE = 'lavin-flowable:test';

async function engineDatabase(network: StartedNetwork, password: string) {
  return startOnFreePorts(async () =>
    new GenericContainer(POSTGRES)
      .withNetwork(network)
      .withNetworkAliases('flowable-db')
      .withEnvironment({ POSTGRES_PASSWORD: password, POSTGRES_DB: 'flowable' })
      .withExposedPorts({ container: 5432, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
      .start(),
  );
}

async function engineServer(network: StartedNetwork, secrets: { password: string; rest: string }) {
  return startOnFreePorts(async () =>
    new GenericContainer(IMAGE)
      .withNetwork(network)
      .withEnvironment({
        SPRING_DATASOURCE_URL: 'jdbc:postgresql://flowable-db:5432/flowable',
        SPRING_DATASOURCE_USERNAME: 'postgres',
        SPRING_DATASOURCE_PASSWORD: secrets.password,
        SPRING_DATASOURCE_DRIVER_CLASS_NAME: 'org.postgresql.Driver',
        FLOWABLE_REST_APP_ADMIN_USER_ID: 'rest-admin',
        FLOWABLE_REST_APP_ADMIN_PASSWORD: secrets.rest,
      })
      .withExposedPorts({ container: 8080, host: await freePort() })
      .withWaitStrategy(
        Wait.forHttp('/flowable-rest/service/management/engine', 8080).withBasicCredentials(
          'rest-admin',
          secrets.rest,
        ),
      )
      .withStartupTimeout(300_000)
      .start(),
  );
}

export async function startFlowable(network: StartedNetwork) {
  const password = randomBytes(16).toString('hex');
  const rest = randomBytes(16).toString('hex');
  const context = resolve(import.meta.dirname, '../../../infra/compose/flowable');
  const [database] = await Promise.all([
    engineDatabase(network, password),
    GenericContainer.fromDockerfile(context).build(IMAGE, { deleteOnExit: false }),
  ]);
  const engine = await engineServer(network, { password, rest });
  const connection = {
    host: database.getHost(),
    port: database.getMappedPort(5432),
    user: 'postgres',
    password,
    database: 'flowable',
  };
  return {
    database,
    engine,
    /** Engine database (holds `lavin_outbox`). */
    connection,
    data: new pg.Pool(connection),
    rest: {
      baseUrl: `http://${engine.getHost()}:${engine.getMappedPort(8080)}/flowable-rest`,
      username: 'rest-admin',
      password: rest,
    },
    async stop() {
      await engine.stop();
      await database.stop();
    },
  };
}

export type StartedFlowable = Awaited<ReturnType<typeof startFlowable>>;
