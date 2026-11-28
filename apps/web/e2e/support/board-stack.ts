// Backend of the kanban browser test (T-116 / AT-06): migrated Lavin DB, Flowable 7.2 with Lavin's
// listener and the tasks API in-process, verifying real Keycloak tokens of the `lavin` realm.
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import {
  buildApp,
  createAuditStore,
  createTokenVerifier,
  loginAuthorizer,
  taskProjector,
  tasksRoutes,
} from '@lavin/api';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import { contentApproval, toBpmnXml } from '@lavin/bpmn';
import { handleOnce, type EventEnvelope } from '@lavin/events';
import { MIGRATIONS_DIR, startFlowable, startLavinDatabase, withClient } from '@lavin/test-kit';
import { flowableClient, relayEngineEvents } from '@lavin/workflow-facade';
import pg from 'pg';
import { Network } from 'testcontainers';
import { migrate } from '../../../../tools/db-migrate/src/index.ts';

export type BoardStack = Awaited<ReturnType<typeof startBoardStack>>;

async function startDatabase() {
  const database = await startLavinDatabase();
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  return database;
}

type Engine = Parameters<typeof tasksRoutes>[0]['engine'];

async function startApi(pool: pg.Pool, keycloakUrl: string, engine: Engine) {
  const issuer = `${keycloakUrl}/realms/lavin`;
  const audit = createAuditStore(pool);
  const app = await buildApp({
    verifyToken: createTokenVerifier({
      issuer,
      audience: 'lavin-api',
      jwksUrl: `${issuer}/protocol/openid-connect/certs`,
    }),
    authorizer: loginAuthorizer(pool, {
      access: async (principal, beforeLoad) => {
        await beforeLoad?.();
        return loadAccess(pool, principal);
      },
      // No cache to drop: access is loaded on every request.
      invalidate: async () => undefined,
    }),
    audit,
    readiness: {},
    issuer,
    modules: [tasksRoutes({ pool, audit, engine })],
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  return { app, url: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}` };
}

export async function startBoardStack(keycloakUrl: string) {
  const network = await new Network().start();
  const [database, bpm] = await Promise.all([startDatabase(), startFlowable(network)]);
  const pool = new pg.Pool({ ...database.app, max: 6 });
  const flowable = flowableClient(bpm.rest);
  await flowable.deploy('content', await toBpmnXml(contentApproval));
  const api = await startApi(pool, keycloakUrl, flowable);
  return {
    pool,
    flowable,
    apiUrl: api.url,
    /** Relays engine events and projects new user tasks onto the content board. */
    pump: (tenantId: string) => pumpEvents(pool, bpm.data, tenantId),
    stop: async () => {
      await api.app.close();
      await Promise.all([pool.end(), bpm.data.end()]);
      await Promise.all([bpm.engine.stop(), database.container.stop()]);
      await bpm.database.stop();
      await network.stop();
    },
  };
}

async function pumpEvents(pool: pg.Pool, engine: pg.Pool, tenantId: string) {
  const handler = taskProjector({ [contentApproval.key]: 'content' });
  await relayEngineEvents(engine, pool, tenantId);
  const { rows } = await pool.query<Record<string, unknown>>(
    "SELECT * FROM evnt.outbox WHERE tenant_id = $1 AND event_type LIKE 'bpm.%' ORDER BY occurred_at",
    [tenantId],
  );
  for (const row of rows) {
    const event = {
      ...row,
      event_id: row['id'],
      occurred_at: (row['occurred_at'] as Date).toISOString(),
    } as unknown as EventEnvelope;
    await handleOnce({ pool, consumer: 'task-projector', handler }, event);
  }
}
