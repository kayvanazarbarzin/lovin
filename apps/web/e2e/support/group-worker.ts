// The customer group consumer for the group browser test (T-537), run in-process the way the
// worker runs it: account changes from the projector and new group versions recompute membership.
import { customerGroupConsumer } from '@lavin/api';
import { handleOnce, type EventEnvelope } from '@lavin/events';
import type pg from 'pg';

async function pump(pool: pg.Pool, consumer: ReturnType<typeof customerGroupConsumer>) {
  const { rows } = await pool.query<Record<string, unknown>>(
    `SELECT * FROM evnt.outbox o WHERE event_type = ANY ($1::text[])
       AND NOT EXISTS (SELECT 1 FROM evnt.inbox i WHERE i.consumer = $2 AND i.event_id = o.id)
     ORDER BY occurred_at`,
    [consumer.eventTypes, consumer.consumer],
  );
  for (const row of rows) {
    const event = {
      ...row,
      event_id: row['id'],
      occurred_at: (row['occurred_at'] as Date).toISOString(),
    } as unknown as EventEnvelope;
    await handleOnce({ pool, ...consumer }, event);
  }
}

export function startGroupWorker(pool: pg.Pool, tenantId: string) {
  const consumer = customerGroupConsumer(tenantId);
  let running = true;
  const loop = (async () => {
    while (running) {
      await pump(pool, consumer).catch((error: unknown) => console.error('group pump', error));
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  })();
  return {
    stop: async () => {
      running = false;
      await loop;
    },
  };
}
