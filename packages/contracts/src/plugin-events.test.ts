import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  isPluginEventType,
  PLUGIN_EVENT_TYPES,
  PLUGIN_EVENTS,
  pluginEventsJsonSchema,
  type PluginEventType,
} from './index.ts';

const TEAM = '8f1c3a52-6a0e-4c55-9b3e-0c1f4f7e2a10';
const USER = '2b7d9e14-31a4-4f0b-8c6d-7a9e5b3c1d20';
const DEAL = 'a1b2c3d4-e5f6-8a7b-8c9d-0e1f2a3b4c5d';

const PAYLOADS: Record<PluginEventType, [aggregate: string, payload: Record<string, unknown>]> = {
  'lead.created.v1': [
    'lead',
    { lead_id: DEAL, crm_ref: '524385297008230401', source: 'form', team_id: TEAM, owner_id: null },
  ],
  'crm.lead.changed.v1': [
    'crm_lead',
    {
      record_id: '524385297008230401',
      revision: 3,
      change: 'updated',
      team_id: TEAM,
      owner_user_id: USER,
    },
  ],
  'contact.created.v1': ['contact', { team_id: TEAM, owner_id: USER }],
  'deal.stage_changed.v1': [
    'deal',
    {
      deal_id: DEAL,
      from: 'new',
      to: 'proposal',
      probability: 40,
      pipeline_key: 'default',
      pipeline_version: '2',
      team_id: TEAM,
      owner_id: USER,
    },
  ],
  'deal.won.v1': [
    'deal',
    {
      deal_id: DEAL,
      from: 'proposal',
      to: 'won',
      probability: 100,
      pipeline_key: 'default',
      pipeline_version: 2,
      team_id: null,
      owner_id: null,
    },
  ],
  'case.created.v1': ['case', { case_id: DEAL, team_id: null, source: 'phone', severity: 'high' }],
  'case.assigned.v1': ['case', { assignee_id: USER, team_id: TEAM }],
  'case.closed.v1': ['case', { consent_id: null, recording_id: null, source: 'bale' }],
};

function envelope(type: PluginEventType, extra: Record<string, unknown> = {}) {
  const [aggregate, payload] = PAYLOADS[type];
  return {
    event_id: '0d9f3c1e-7b2a-4e6d-9c8b-1a2b3c4d5e6f',
    event_type: type,
    tenant_id: '11111111-2222-4333-8444-555555555555',
    occurred_at: '2026-12-14T09:30:00.000Z',
    aggregate_type: aggregate,
    aggregate_id: DEAL,
    aggregate_version: 2,
    payload: { ...payload, ...extra },
  };
}

describe('plugin event catalogue (T-546)', () => {
  it('lists versioned events, each with the permission that gates it', () => {
    expect(PLUGIN_EVENT_TYPES).toHaveLength(8);
    for (const type of PLUGIN_EVENT_TYPES) {
      expect(type).toMatch(/^[a-z_]+(\.[a-z_]+)*\.v1$/);
      expect(PLUGIN_EVENTS[type].permission).toMatch(/^[a-z_]+\.[a-z_]+\.view$/);
    }
    expect(isPluginEventType('case.closed.v1')).toBe(true);
    expect(isPluginEventType('plugin.enabled.v1')).toBe(false);
    expect(isPluginEventType('toString')).toBe(false);
  });

  it.each(PLUGIN_EVENT_TYPES)(
    '%s accepts what Lavin emits and sends only its own fields',
    (type) => {
      const parsed = PLUGIN_EVENTS[type].schema.parse({
        ...envelope(type, { phone: '+989121234567' }),
        actor: { type: 'user', id: USER },
        correlation_id: 'internal',
      });
      expect(parsed).not.toHaveProperty('actor');
      expect(parsed).not.toHaveProperty('correlation_id');
      expect(parsed.payload).not.toHaveProperty('phone');
    },
  );

  it.each(PLUGIN_EVENT_TYPES)('%s refuses a missing field or another event type', (type) => {
    const schema = PLUGIN_EVENTS[type].schema;
    const { payload } = envelope(type);
    const [first] = Object.keys(payload);
    const { [String(first)]: _dropped, ...rest } = payload;
    expect(schema.safeParse({ ...envelope(type), payload: rest }).success).toBe(false);
    const other = PLUGIN_EVENT_TYPES.find((name) => name !== type);
    expect(schema.safeParse({ ...envelope(type), event_type: other }).success).toBe(false);
  });

  it('turns a numeric pipeline version given as text into a number', () => {
    const parsed = PLUGIN_EVENTS['deal.stage_changed.v1'].schema.parse(
      envelope('deal.stage_changed.v1'),
    );
    expect(parsed.payload['pipeline_version']).toBe(2);
  });

  it('is published unchanged in docs/plugins/events.schema.json', () => {
    const file = new URL('../../../docs/plugins/events.schema.json', import.meta.url);
    const published: unknown = JSON.parse(readFileSync(file, 'utf8'));
    expect(published).toEqual(pluginEventsJsonSchema());
  });
});
