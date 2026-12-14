// The public event catalogue for plugins (T-546, ADR-012 §2 "events out"). Each `*.v1` schema is a
// published contract: a plugin receives exactly these fields, and a breaking change is a new `v2`
// type. Objects are open in the published JSON Schema (`io: 'input'`), so v1 may gain fields and a
// plugin must ignore the ones it does not know. Each event names the permission a plugin needs,
// with a scope that covers the record, to receive it.
import { z } from 'zod';

const id = z.guid();
const ref = z.guid().nullable();
const cortezaId = z.string().regex(/^\d{1,19}$/);
const label = z.string().min(1).max(64);

function event<const T extends string, const A extends string>(
  type: T,
  aggregate: A,
  payload: z.ZodRawShape,
) {
  return z.object({
    event_id: z.uuid(),
    event_type: z.literal(type),
    tenant_id: z.uuid(),
    occurred_at: z.iso.datetime({ offset: true }),
    aggregate_type: z.literal(aggregate),
    aggregate_id: z.uuid(),
    aggregate_version: z.int().nonnegative(),
    payload: z.object(payload),
  });
}

const dealMove = {
  deal_id: id,
  from: label,
  to: label,
  probability: z.number().min(0).max(100).nullable(),
  pipeline_key: label,
  pipeline_version: z.coerce.number().int().nonnegative(),
  team_id: ref,
  owner_id: ref,
};

export const PLUGIN_EVENTS = {
  'lead.created.v1': {
    permission: 'crm.lead.view',
    schema: event('lead.created.v1', 'lead', {
      lead_id: id,
      crm_ref: cortezaId,
      source: label,
      team_id: ref,
      owner_id: ref,
    }),
  },
  'crm.lead.changed.v1': {
    permission: 'crm.lead.view',
    schema: event('crm.lead.changed.v1', 'crm_lead', {
      record_id: cortezaId,
      revision: z.int().nonnegative(),
      change: z.enum(['created', 'updated', 'deleted']),
      team_id: ref,
      owner_user_id: ref,
    }),
  },
  'contact.created.v1': {
    permission: 'crm.contact.view',
    schema: event('contact.created.v1', 'contact', { team_id: ref, owner_id: ref }),
  },
  'deal.stage_changed.v1': {
    permission: 'crm.deal.view',
    schema: event('deal.stage_changed.v1', 'deal', dealMove),
  },
  'deal.won.v1': {
    permission: 'crm.deal.view',
    schema: event('deal.won.v1', 'deal', dealMove),
  },
  'case.created.v1': {
    permission: 'support.case.view',
    schema: event('case.created.v1', 'case', {
      case_id: id,
      team_id: ref,
      source: label,
      severity: z.enum(['critical', 'high', 'medium', 'low']),
    }),
  },
  'case.assigned.v1': {
    permission: 'support.case.view',
    schema: event('case.assigned.v1', 'case', { assignee_id: id, team_id: ref }),
  },
  'case.closed.v1': {
    permission: 'support.case.view',
    schema: event('case.closed.v1', 'case', { consent_id: ref, recording_id: ref, source: label }),
  },
} as const;

export type PluginEventType = keyof typeof PLUGIN_EVENTS;
export const PLUGIN_EVENT_TYPES = Object.keys(PLUGIN_EVENTS) as PluginEventType[];

export const isPluginEventType = (type: string): type is PluginEventType =>
  Object.hasOwn(PLUGIN_EVENTS, type);

/** The catalogue as one JSON Schema document (docs/plugins/events.schema.json). */
export function pluginEventsJsonSchema() {
  const definitions = Object.fromEntries(
    PLUGIN_EVENT_TYPES.map((type) => {
      const { $schema: _dialect, ...schema } = z.toJSONSchema(PLUGIN_EVENTS[type].schema, {
        io: 'input',
      });
      return [type, schema];
    }),
  );
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'urn:lavin:plugin-events:v1',
    title: 'Lavin plugin events',
    oneOf: PLUGIN_EVENT_TYPES.map((type) => ({ $ref: `#/$defs/${type}` })),
    $defs: definitions,
  };
}
