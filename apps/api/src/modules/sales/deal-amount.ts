// The deal's amount follows its product lines (T-554; owner 2026-12-16: the deal amount = the
// lines' total). The consumer copies the current net total (after discounts, before VAT) to the
// deal in the CRM through the adapter's derived write; it reads the saved set, not the event, so a
// replayed or late event changes nothing. While a deal has lines, a manual amount edit is refused.
import { recordIdOf, type CrmRepository } from '@lavin/crm-adapter';
import type { EventHandler } from '@lavin/events';
import type { Pool } from 'pg';
import { DEAL_LINES_EVENT } from './deal-lines.ts';

export function dealAmountConsumer(tenantId: string, crm: CrmRepository) {
  const handler: EventHandler = async (event, tx) => {
    if (event.tenant_id !== tenantId) return;
    const recordId = recordIdOf(tenantId, 'deal', event.aggregate_id);
    if (!recordId) return;
    const { rows } = await tx.query<{ net_total: number; lines: number }>(
      `SELECT s.net_total::float8 AS net_total,
              (SELECT count(*)::int FROM sale.deal_line l
                WHERE l.tenant_id = s.tenant_id AND l.deal_id = s.deal_id) AS lines
         FROM sale.deal_line_set s WHERE s.tenant_id = $1 AND s.deal_id = $2`,
      [tenantId, event.aggregate_id],
    );
    const set = rows[0];
    if (!set || set.lines === 0) return;
    await crm.setDealAmount(tenantId, recordId, set.net_total);
  };
  return { consumer: 'sales-deal-amount', eventTypes: [DEAL_LINES_EVENT], handler };
}

/** Whether the deal's amount comes from its product lines; given to the crm module's PATCH. */
export function dealAmountLocked(pool: Pool) {
  return async (tenantId: string, dealId: string) => {
    const { rows } = await pool.query(
      'SELECT 1 FROM sale.deal_line WHERE tenant_id = $1 AND deal_id = $2 LIMIT 1',
      [tenantId, dealId],
    );
    return rows.length > 0;
  };
}
