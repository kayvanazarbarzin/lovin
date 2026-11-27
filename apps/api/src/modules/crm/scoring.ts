import { recordIdOf, type CrmRepository } from '@lavin/crm-adapter';
import type { EventHandler } from '@lavin/events';
import { activeVersion, LEAD_SCORING_KEY, leadScoringSchema, ruleScore } from '@lavin/settings';

type Database = Parameters<EventHandler>[1];
const LEAD_EVENT = 'crm.lead.changed.v1';
const SETTING_EVENT = 'setting.changed.v1';
const BATCH_SIZE = 100;

async function rescoreProjectedLeads(
  tx: Database,
  tenantId: string,
  rescore: (id: string) => Promise<void>,
) {
  let after = '';
  for (;;) {
    const { rows } = await tx.query<{ record_id: string }>(
      `SELECT record_id FROM sale.crm_record
        WHERE tenant_id = $1 AND entity = 'lead' AND NOT deleted AND record_id > $2
        ORDER BY record_id LIMIT $3`,
      [tenantId, after, BATCH_SIZE],
    );
    for (const { record_id } of rows) await rescore(record_id);
    const last = rows.at(-1);
    if (rows.length < BATCH_SIZE || !last) return;
    after = last.record_id;
  }
}

/** Replays use the currently active rules and live fields, even when notifications arrive late. */
export function leadScoringConsumer(tenantId: string, crm: CrmRepository) {
  const handler: EventHandler = async (event, tx) => {
    if (event.tenant_id !== tenantId) return;
    const rulesChanged =
      event.event_type === SETTING_EVENT &&
      event.payload['key'] === LEAD_SCORING_KEY &&
      event.payload['environment'] === 'prod';
    const id =
      event.event_type === LEAD_EVENT ? recordIdOf(tenantId, 'lead', event.aggregate_id) : null;
    if (!id && !rulesChanged) return;

    // Serializes a replay with any concurrent scoring run for this tenant.
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `lead-scoring:${tenantId}`,
    ]);
    const active = await activeVersion(tx, {
      tenant: tenantId,
      key: LEAD_SCORING_KEY,
      environment: 'prod',
    });
    if (!active) return;
    const rules = leadScoringSchema.parse(active.value);
    const rescore = (id: string) =>
      crm.rescoreLead(tenantId, id, (fields) => ruleScore(rules, fields));
    if (rulesChanged) await rescoreProjectedLeads(tx, tenantId, rescore);
    else if (id) await rescore(id);
  };
  return { consumer: 'crm-lead-scoring', eventTypes: [LEAD_EVENT, SETTING_EVENT], handler };
}
