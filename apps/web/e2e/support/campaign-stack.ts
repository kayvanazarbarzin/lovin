// Backend of the marketing browser test (T-326): migrated Lavin DB, Flowable 7.2 with Lavin's
// listener and BPM-CAMPAIGN-01, and the marketing, content and tasks APIs in-process (with the
// campaign card rules), verifying real Keycloak tokens of the `lavin` realm. `pump` plays the
// worker: starts submitted campaigns' processes, relays engine events and projects the cards.
import {
  backgroundConsumers,
  CAMPAIGN_CARD,
  campaignHook,
  contentRoutes,
  marketingRoutes,
  tasksRoutes,
} from '@lavin/api';
import { campaignApproval, toBpmnXml } from '@lavin/bpmn';
import { handleOnce, type EventEnvelope } from '@lavin/events';
import { startFlowable } from '@lavin/test-kit';
import { flowableClient, relayEngineEvents } from '@lavin/workflow-facade';
import pg from 'pg';
import { Network } from 'testcontainers';
import { startApi, startDatabase } from './api-stack.ts';

const PUMPED = ['task-projector', 'campaign-review-starter'];

type Engine = ReturnType<typeof flowableClient>;

/** Plays the worker's part for one tenant: relays engine events and runs the pumped consumers. */
function eventPump(pool: pg.Pool, engineData: pg.Pool, engine: Engine) {
  const consumers = backgroundConsumers(engine).filter((item) => PUMPED.includes(item.consumer));
  const delivered = new Set<string>();
  const pumpOnce = async (tenantId: string) => {
    await relayEngineEvents(engineData, pool, tenantId);
    const { rows } = await pool.query<Record<string, unknown>>(
      'SELECT * FROM evnt.outbox WHERE tenant_id = $1 ORDER BY occurred_at',
      [tenantId],
    );
    const fresh = rows.filter((row) => !delivered.has(String(row['id'])));
    for (const row of fresh) {
      delivered.add(String(row['id']));
      const event = {
        ...row,
        event_id: row['id'],
        occurred_at: (row['occurred_at'] as Date).toISOString(),
      } as unknown as EventEnvelope;
      for (const { consumer, handler, eventTypes } of consumers)
        if (eventTypes.includes(event.event_type))
          await handleOnce({ pool, consumer, handler }, event);
    }
    return fresh.length;
  };
  // Engine instances start asynchronously: run until nothing new happens.
  return async (tenantId: string) => {
    for (let round = 0; round < 8 && (await pumpOnce(tenantId)) > 0; round++);
  };
}

export async function startCampaignStack(keycloakUrl: string, webUrl: string) {
  const network = await new Network().start();
  const [database, bpm] = await Promise.all([startDatabase(), startFlowable(network)]);
  const pool = new pg.Pool({ ...database.app, max: 6 });
  const flowable = flowableClient(bpm.rest);
  await flowable.deploy('campaign', await toBpmnXml(campaignApproval));
  const api = await startApi(pool, keycloakUrl, (audit) => [
    contentRoutes({ pool, audit }),
    marketingRoutes({ pool, audit, webUrl }),
    tasksRoutes({ pool, audit, engine: flowable, hooks: { [CAMPAIGN_CARD]: campaignHook } }),
  ]);
  return {
    pool,
    apiUrl: api.url,
    pump: eventPump(pool, bpm.data, flowable),
    stop: async () => {
      await api.app.close();
      await Promise.all([pool.end(), bpm.data.end()]);
      await Promise.all([bpm.engine.stop(), database.container.stop()]);
      await bpm.database.stop();
      await network.stop();
    },
  };
}
