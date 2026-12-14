// Plugin event intake (T-546, ADR-012 §2 events out). For each catalogue event, one delivery row per
// plugin of the tenant that is enabled, subscribed to the event in its signed manifest, and allowed
// to see the record with its own Access. It runs in the consumer's inbox transaction, so a replayed
// event adds nothing; the unique (tenant, plugin, event) row guards a second path. The body holds
// only the catalogue's fields; an event that does not fit its schema fails loudly (dead letter).
// The delivery job asks `mayReceive` again just before sending.
import { loadAccess } from '@lavin/authz';
import { isPluginEventType, PLUGIN_EVENTS } from '@lavin/contracts';
import type { EventHandler } from '@lavin/events';
import type { ClientBase, Pool } from 'pg';
import { visibleTo, type PluginEvent } from './event-scope.ts';

export const PLUGIN_EVENTS_CONSUMER = 'api-plugin-events';

/** Enabled plugins of the tenant whose manifest subscribes to the event type. */
export const SUBSCRIBERS = `
  SELECT t.plugin_id, t.client_id
    FROM conf.plugin_tenant t JOIN conf.plugin p ON p.id = t.plugin_id
   WHERE t.tenant_id = $1 AND t.enabled AND p.manifest -> 'events' ? $2`;

export interface Subscriber {
  plugin_id: string;
  client_id: string;
}

async function subscribers(tx: ClientBase, tenantId: string, eventType: string) {
  const { rows } = await tx.query<Subscriber>(`${SUBSCRIBERS} ORDER BY t.plugin_id`, [
    tenantId,
    eventType,
  ]);
  return rows;
}

/** Whether the plugin's own Access (binding and approved scope) sees the event's record. */
export async function mayReceive(db: ClientBase | Pool, plugin: Subscriber, event: PluginEvent) {
  const principal = {
    kind: 'service' as const,
    subject: plugin.client_id,
    clientId: plugin.client_id,
    tenantId: event.tenant_id,
    groups: [],
  };
  const access = await loadAccess(db, principal);
  return visibleTo(db, access, event, PLUGIN_EVENTS[event.event_type].permission);
}

export function pluginEventIntake(): EventHandler {
  return async (envelope, tx) => {
    const type = envelope.event_type;
    if (!isPluginEventType(type)) return;
    const plugins = await subscribers(tx, envelope.tenant_id, type);
    if (plugins.length === 0) return;
    const body = PLUGIN_EVENTS[type].schema.parse(envelope);
    const event = { ...body, event_type: type, payload: body.payload as Record<string, unknown> };
    for (const plugin of plugins) {
      if (!(await mayReceive(tx, plugin, event))) continue;
      await tx.query(
        `INSERT INTO evnt.plugin_delivery (tenant_id, plugin_id, event_id, event_type, body)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT (tenant_id, plugin_id, event_id) DO NOTHING`,
        [envelope.tenant_id, plugin.plugin_id, envelope.event_id, type, body],
      );
    }
  };
}
