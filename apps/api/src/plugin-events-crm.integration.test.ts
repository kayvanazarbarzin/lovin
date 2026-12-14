// @integration — T-546 CRM events for a plugin enabled for one team with the lead, contact and deal
// view permissions. Each CRM event carries the record's team and owner as they were when it
// happened (the projection may lag Corteza), so the scope check needs no CRM call: an event of the
// plugin's team is delivered, signed for it; one of another team or without a team is not. The
// payloads are those the producers write (their own tests check them against the catalogue).
import { randomUUID } from 'node:crypto';
import { verifyEventSignature } from '@lavin/http';
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pluginClientId } from './modules/plugins/index.ts';
import {
  crmEvent,
  deliveries,
  drain,
  intake,
  startEventHarness,
  type EventHarness,
} from './test-support/plugin-events.ts';

disableRyukOnWindows();
const SALES = 'acme.sales-sync';
let h: EventHarness;

beforeAll(async () => {
  h = await startEventHarness();
  await h.install(SALES, {
    events: [
      'lead.created.v1',
      'crm.lead.changed.v1',
      'contact.created.v1',
      'deal.stage_changed.v1',
      'deal.won.v1',
    ],
    permissions: ['crm.lead.view', 'crm.contact.view', 'crm.deal.view'],
    on: true,
  });
}, 600_000);

afterAll(() => h?.stop(), 120_000);

function events(team: string | null) {
  const owner = randomUUID();
  const move = {
    deal_id: randomUUID(),
    from: 'proposal',
    to: 'won',
    probability: 100,
    pipeline_key: 'b2b',
    pipeline_version: 1,
    team_id: team,
    owner_id: owner,
  };
  return [
    {
      type: 'lead.created.v1',
      aggregate: 'lead',
      payload: {
        lead_id: randomUUID(),
        crm_ref: '42',
        source: 'form',
        team_id: team,
        owner_id: owner,
      },
    },
    {
      type: 'crm.lead.changed.v1',
      aggregate: 'crm_lead',
      payload: {
        record_id: '42',
        revision: 2,
        change: 'updated',
        team_id: team,
        owner_user_id: owner,
      },
    },
    {
      type: 'contact.created.v1',
      aggregate: 'contact',
      payload: { team_id: team, owner_id: owner },
    },
    { type: 'deal.stage_changed.v1', aggregate: 'deal', payload: move },
    { type: 'deal.won.v1', aggregate: 'deal', payload: move },
  ].map((event) => crmEvent(h, event));
}

describe('plugin CRM events (T-546)', () => {
  it("delivers each CRM event of the plugin's team, signed for it", async () => {
    const sent = events(h.teams.own);
    for (const event of sent) expect(await intake(h, event)).toBe(true);
    await drain(h);
    const received = h.received.splice(0);
    const { keys } = await h.keys.jwks(h.tenant);
    const audience = pluginClientId(SALES, h.tenant);
    for (const request of received) {
      const { headers, body } = request;
      expect(await verifyEventSignature({ keys, headers, body, audience })).toBe(true);
    }
    const types = received.map(
      (request) => (JSON.parse(request.body) as { event_type: string }).event_type,
    );
    expect(types.sort()).toEqual(sent.map((event) => event.event_type).sort());
    for (const event of sent)
      expect((await deliveries(h, event.event_id))[0]?.status).toBe('delivered');
  });

  it('sends no CRM event of another team or without a team', async () => {
    const sent = [...events(h.teams.other), ...events(null)];
    for (const event of sent) await intake(h, event);
    await drain(h);
    expect(h.received.splice(0)).toEqual([]);
    for (const event of sent) expect(await deliveries(h, event.event_id)).toEqual([]);
  });
});
