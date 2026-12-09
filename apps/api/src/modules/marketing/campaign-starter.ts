// `campaign-review-starter` (T-325), run by apps/worker inbox-deduplicated:
// marketing.campaign.updated.v1 → a campaign in `in_review` without an engine instance starts
// BPM-CAMPAIGN-01 once (business key = campaign id) with the campaign as related record, its unit,
// team and owner (who gets rework tasks) and its period (the start/end timers). The campaign row
// is locked, so re-running or a redelivery starts nothing twice.
import type { EventHandler } from '@lavin/events';
import type { ClientBase } from 'pg';
import { CAMPAIGN_CARD, CAMPAIGN_PROCESS, CAMPAIGN_UPDATED } from './campaign-review.ts';

export interface CampaignEngine {
  start(
    key: string,
    variables: Record<string, unknown>,
    businessKey?: string,
  ): Promise<{ id: string }>;
}

interface Locked {
  status: string;
  process_instance_id: string | null;
  business_unit_id: string;
  team_id: string | null;
  owner_id: string;
  starts_at: Date;
  ends_at: Date;
}

async function lockCampaign(tx: ClientBase, id: string, tenantId: string) {
  const { rows } = await tx.query<Locked>(
    `SELECT status, process_instance_id, business_unit_id, team_id, owner_id, starts_at, ends_at
       FROM mktg.campaign WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
    [id, tenantId],
  );
  return rows[0];
}

export function startCampaignReview(engine: CampaignEngine): EventHandler {
  return async (event, tx) => {
    if (event.event_type !== CAMPAIGN_UPDATED) return;
    const id = String(event.payload['campaign_id']);
    const campaign = await lockCampaign(tx, id, event.tenant_id);
    if (campaign?.status !== 'in_review' || campaign.process_instance_id) return;
    const variables = {
      lavinRelatedType: CAMPAIGN_CARD,
      lavinRelatedId: id,
      lavinBusinessUnitId: campaign.business_unit_id,
      ...(campaign.team_id ? { lavinTeamId: campaign.team_id } : {}),
      lavinOwnerId: campaign.owner_id,
      startsAt: campaign.starts_at.toISOString(),
      endsAt: campaign.ends_at.toISOString(),
    };
    const instance = await engine.start(CAMPAIGN_PROCESS, variables, id);
    await tx.query('UPDATE mktg.campaign SET process_instance_id = $2 WHERE id = $1', [
      id,
      instance.id,
    ]);
  };
}
