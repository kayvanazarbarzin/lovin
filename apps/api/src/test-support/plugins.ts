// Plugin test helpers: a plugin's own token (private_key_jwt, as the plugin would ask Keycloak), and
// delivery of a plugin event to its consumer as packages/events runs it, inside one transaction
// (the handler takes the tenant's advisory transaction lock).
import { randomUUID, type KeyObject } from 'node:crypto';
import { PLUGIN_EVENTS, type PluginEventType } from '@lavin/contracts';
import type { EventEnvelope, EventHandler } from '@lavin/events';
import { SignJWT } from 'jose';
import type pg from 'pg';

/** client_credentials with a client assertion signed by the plugin's key; null when refused. */
export async function clientToken(input: {
  realm: string;
  clientId: string;
  privateKey: KeyObject;
  kid: string;
}) {
  const { realm, clientId } = input;
  const now = Math.floor(Date.now() / 1000);
  const assertion = await new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: input.kid })
    .setIssuer(clientId)
    .setSubject(clientId)
    .setAudience(realm)
    .setJti(randomUUID())
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .sign(input.privateKey);
  const response = await fetch(`${realm}/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: assertion,
    }),
  });
  if (!response.ok) return null;
  const body = (await response.json()) as { access_token: string };
  return { authorization: `Bearer ${body.access_token}` };
}

/** Runs `handler` on the latest outbox event of `eventType`; throws when there is none. */
export async function deliverLatest(pool: pg.Pool, handler: EventHandler, eventType: string) {
  const { rows } = await pool.query<EventEnvelope>(
    `SELECT id AS event_id, event_type, schema_version, tenant_id, aggregate_type, aggregate_id,
            aggregate_version::int, occurred_at, correlation_id, causation_id, actor, payload
       FROM evnt.outbox WHERE event_type = $1 ORDER BY occurred_at DESC, id DESC LIMIT 1`,
    [eventType],
  );
  const event = rows[0];
  if (!event) throw new Error(`no ${eventType} in the outbox`);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await handler(event, client);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** T-546 contract check: the tenant's outbox events of a catalogue type, as the bus carries them
 * (ISO time), and the ids of those the published schema refuses. */
export async function catalogueCheck(pool: pg.Pool, tenantId: string, eventType: PluginEventType) {
  const { rows } = await pool.query<EventEnvelope>(
    `SELECT id AS event_id, event_type, tenant_id, aggregate_type, aggregate_id,
            aggregate_version::int, occurred_at, actor, payload
       FROM evnt.outbox WHERE tenant_id = $1 AND event_type = $2`,
    [tenantId, eventType],
  );
  const refused = rows.filter((row) => {
    const envelope = { ...row, occurred_at: new Date(row.occurred_at).toISOString() };
    return !PLUGIN_EVENTS[eventType].schema.safeParse(envelope).success;
  });
  return { checked: rows.length, refused: refused.map((row) => row.event_id) };
}
