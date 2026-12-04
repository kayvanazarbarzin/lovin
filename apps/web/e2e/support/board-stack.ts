// Backend of the kanban browser test (T-116 / AT-06): migrated Lavin DB, Flowable 7.2 with Lavin's
// listener and the tasks API in-process, verifying real Keycloak tokens of the `lavin` realm.
import { taskProjector, tasksRoutes } from '@lavin/api';
import { contentApproval, toBpmnXml } from '@lavin/bpmn';
import { handleOnce, type EventEnvelope } from '@lavin/events';
import { startFlowable } from '@lavin/test-kit';
import { flowableClient, relayEngineEvents } from '@lavin/workflow-facade';
import pg from 'pg';
import { Network } from 'testcontainers';
import { startApi, startDatabase } from './api-stack.ts';

export type BoardStack = Awaited<ReturnType<typeof startBoardStack>>;

export async function startBoardStack(keycloakUrl: string) {
  const network = await new Network().start();
  const [database, bpm] = await Promise.all([startDatabase(), startFlowable(network)]);
  const pool = new pg.Pool({ ...database.app, max: 6 });
  const flowable = flowableClient(bpm.rest);
  await flowable.deploy('content', await toBpmnXml(contentApproval));
  const api = await startApi(pool, keycloakUrl, (audit) => [
    tasksRoutes({ pool, audit, engine: flowable }),
  ]);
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
