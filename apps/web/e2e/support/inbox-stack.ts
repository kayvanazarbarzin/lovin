// Backend of the inbox browser test (T-210): migrated Lavin DB with the settings catalog, the inbox
// API in-process (real Keycloak tokens), and a helper that stores and routes a webchat message as
// the gateway and the worker's `inbox-router` would.
import { randomUUID } from 'node:crypto';
import { inboxRouter, inboxRoutes } from '@lavin/api';
import { storeInbound } from '@lavin/channel-gateway';
import { handleOnce, type EventEnvelope } from '@lavin/events';
import { CATALOG, syncDefinitions } from '@lavin/settings';
import pg from 'pg';
import { startApi, startDatabase } from './api-stack.ts';

export type InboxStack = Awaited<ReturnType<typeof startInboxStack>>;

export interface Inbound {
  tenant: string;
  account: string;
  team: string;
  text: string;
  /** Visitor id; a new visitor (new conversation) when absent. */
  chatId?: string;
}

async function receivedEvent(pool: pg.Pool, messageId: string) {
  const { rows } = await pool.query<EventEnvelope>(
    `SELECT id AS event_id, tenant_id, event_type, schema_version, aggregate_type, aggregate_id,
            aggregate_version::int, occurred_at, correlation_id, causation_id, actor, payload
       FROM evnt.outbox WHERE event_type = 'message.received.v1' AND aggregate_id::text = $1`,
    [messageId],
  );
  if (!rows[0]) throw new Error('no received event');
  return rows[0];
}

/** Stores the message, puts its conversation in `team`, then routes it (→ live update). */
export async function receive(pool: pg.Pool, input: Inbound) {
  const externalId = `webchat:${randomUUID()}`;
  const chatId = input.chatId ?? randomUUID();
  const account = { id: input.account, tenantId: input.tenant, provider: 'webchat' as const };
  const date = Math.floor(Date.now() / 1000);
  const message = { chatId, externalId, senderId: null, text: input.text, attachments: [], date };
  await storeInbound(pool, account, message);
  const { rows } = await pool.query<{ id: string; conversation_id: string }>(
    'SELECT id, conversation_id FROM chnl.message WHERE external_message_id = $1',
    [externalId],
  );
  const stored = rows[0];
  if (!stored) throw new Error('inbound message not stored');
  await pool.query('UPDATE chnl.conversation SET team_id = $2 WHERE id = $1', [
    stored.conversation_id,
    input.team,
  ]);
  const event = await receivedEvent(pool, stored.id);
  await handleOnce({ pool, consumer: 'inbox-router', handler: inboxRouter() }, event);
  return { conversationId: stored.conversation_id, chatId };
}

export async function startInboxStack(keycloakUrl: string) {
  const database = await startDatabase();
  const pool = new pg.Pool({ ...database.app, max: 8 });
  await syncDefinitions(pool, CATALOG);
  const api = await startApi(pool, keycloakUrl, (audit) => [inboxRoutes({ pool, audit })]);
  return {
    pool,
    apiUrl: api.url,
    receive: (input: Inbound) => receive(pool, input),
    stop: async () => {
      await api.app.close();
      await pool.end();
      await database.container.stop();
    },
  };
}
