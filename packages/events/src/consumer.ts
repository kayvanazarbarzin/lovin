import { AckPolicy, DeliverPolicy, type JsMsg } from '@nats-io/jetstream';
import { observed } from '@lavin/observability';
import type { ClientBase, Pool } from 'pg';
import { backoffDelay, DEFAULT_BACKOFF, type BackoffOptions } from './backoff.ts';
import { eventEnvelopeSchema, subjectFor, type EventEnvelope } from './envelope.ts';
import type { Running } from './relay.ts';
import { STREAM_NAME, type EventBus } from './stream.ts';

/** Runs inside the same transaction as the inbox row, so its DB effects happen exactly once. */
export type EventHandler = (event: EventEnvelope, tx: ClientBase) => Promise<void>;

export interface ConsumeOptions {
  bus: EventBus;
  pool: Pool;
  /** Durable consumer name; also the evnt.inbox dedupe key. */
  consumer: string;
  /** Event types to receive, e.g. ['lead.created.v1']; default: all. */
  eventTypes?: string[];
  handler: EventHandler;
  maxAttempts?: number;
  backoff?: BackoffOptions;
}

/** Thrown by a handler that cannot run yet (e.g. an open channel circuit breaker, T-212): the event
 * is redelivered after `delayMs` and never dead-lettered, however often it was deferred. */
export class DeferredError extends Error {
  readonly delayMs: number;
  constructor(message: string, delayMs: number) {
    super(message);
    this.name = 'DeferredError';
    this.delayMs = Math.max(0, Math.ceil(delayMs));
  }
}

const NANOS_PER_MS = 1_000_000;
const UNKNOWN_EVENT_ID = '00000000-0000-0000-0000-000000000000';

export async function consume(options: ConsumeOptions): Promise<Running> {
  const { bus, consumer } = options;
  const filters = options.eventTypes?.map(subjectFor) ?? ['lavin.events.>'];
  // Create or update (T-562): a durable whose event types changed in a release keeps its position;
  // a plain create answers "consumer already exists" once the filter differs.
  await bus.manager.consumers.addOrUpdate(STREAM_NAME, {
    durable_name: consumer,
    ack_policy: AckPolicy.Explicit,
    deliver_policy: DeliverPolicy.All,
    filter_subjects: filters,
    ack_wait: 30_000 * NANOS_PER_MS,
  });
  const messages = await (await bus.js.consumers.get(STREAM_NAME, consumer)).consume();
  const loop = (async () => {
    for await (const message of messages) await handleMessage(message, options);
  })();
  return {
    async stop() {
      await messages.close();
      await loop;
    },
  };
}

async function handleMessage(message: JsMsg, options: ConsumeOptions): Promise<void> {
  const parsed = eventEnvelopeSchema.safeParse(safeJson(message));
  if (!parsed.success) {
    // Poison: retrying cannot fix a malformed envelope.
    await deadLetter(options, UNKNOWN_EVENT_ID, { raw: message.string() }, parsed.error.message);
    message.term('invalid envelope');
    return;
  }
  try {
    await processOnce(options, parsed.data);
    if (message.info.deliveryCount > 1) await clearFailures(options, parsed.data.event_id);
    message.ack();
  } catch (error) {
    if (error instanceof DeferredError) message.nak(error.delayMs);
    else await failed(message, options, parsed.data, String(error));
  }
}

/** Retries a failed event with back-off and dead-letters it at `maxAttempts` real failures. */
async function failed(
  message: JsMsg,
  options: ConsumeOptions,
  event: EventEnvelope,
  error: string,
): Promise<void> {
  const backoff = options.backoff ?? DEFAULT_BACKOFF;
  const failures = await countFailure(options, event.event_id).catch(() => undefined);
  if (failures === undefined) {
    // The database is unreachable: neither the count nor a dead letter can be written now.
    message.nak(backoffDelay(message.info.deliveryCount, backoff));
  } else if (failures >= (options.maxAttempts ?? 5)) {
    await deadLetter(options, event.event_id, event, error);
    message.term('max attempts reached');
  } else {
    message.nak(backoffDelay(failures, backoff));
  }
}

/** Counted apart from deferrals: JetStream's delivery count includes every deferred redelivery,
 * so a send deferred through a long outage would be dead-lettered on its first real failure. */
async function countFailure(options: ConsumeOptions, eventId: string): Promise<number> {
  const { rows } = await options.pool.query<{ failures: number }>(
    `INSERT INTO evnt.delivery_failure (consumer, event_id, failures) VALUES ($1, $2, 1)
     ON CONFLICT (consumer, event_id) DO UPDATE
       SET failures = evnt.delivery_failure.failures + 1, last_failed_at = now()
     RETURNING failures`,
    [options.consumer, eventId],
  );
  return rows[0]?.failures ?? 1;
}

/** A leftover row is harmless (the inbox already holds the event), so a failed delete is ignored. */
async function clearFailures(options: ConsumeOptions, eventId: string): Promise<void> {
  await options.pool
    .query('DELETE FROM evnt.delivery_failure WHERE consumer = $1 AND event_id = $2', [
      options.consumer,
      eventId,
    ])
    .catch(() => undefined);
}

/** Runs `handler` for an event at most once per consumer (inbox dedupe in the handler's transaction). */
export async function handleOnce(
  options: Pick<ConsumeOptions, 'pool' | 'consumer' | 'handler'>,
  event: EventEnvelope,
): Promise<boolean> {
  return processOnce(options, event);
}

async function processOnce(
  options: Pick<ConsumeOptions, 'pool' | 'consumer' | 'handler'>,
  event: EventEnvelope,
): Promise<boolean> {
  const client = await options.pool.connect();
  try {
    await client.query('BEGIN');
    const inbox = await client.query(
      'INSERT INTO evnt.inbox (consumer, event_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [options.consumer, event.event_id],
    );
    if (inbox.rowCount === 1)
      await observed('consumer.process', event.correlation_id, () =>
        options.handler(event, client),
      );
    await client.query('COMMIT');
    return inbox.rowCount === 1;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function deadLetter(
  options: ConsumeOptions,
  eventId: string,
  envelope: unknown,
  error: string,
): Promise<void> {
  await options.pool.query(
    `WITH cleared AS (DELETE FROM evnt.delivery_failure WHERE consumer = $1 AND event_id = $2)
     INSERT INTO evnt.dead_letter (consumer, event_id, envelope, error) VALUES ($1, $2, $3, $4)`,
    [options.consumer, eventId, envelope, error],
  );
}

function safeJson(message: JsMsg): unknown {
  try {
    return message.json();
  } catch {
    return undefined;
  }
}
