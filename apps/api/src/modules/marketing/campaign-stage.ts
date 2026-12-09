// BPM-CAMPAIGN-01 service tasks (T-325), run by apps/worker's external worker: `campaign.start`
// (the start timer fired, or a person started it early) moves a scheduled campaign to running;
// `campaign.finish` (the end timer fired, or a person ended it) moves a running one to completed.
// Each is a step without an actor plus an audit row and event as the process. A job for a campaign
// already in another stage changes nothing, so a retried job is harmless.
import type { Pool } from 'pg';
import { transaction } from '../../db.ts';
import { addStep, CAMPAIGN_CARD, recordStage, setStage } from './campaign-review.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function campaignIdOf(variables: Record<string, unknown>) {
  const id = variables['lavinRelatedId'];
  if (variables['lavinRelatedType'] !== CAMPAIGN_CARD || typeof id !== 'string' || !UUID.test(id))
    throw new Error('process variables lavinRelatedType/lavinRelatedId do not name a campaign');
  return id;
}

type Job = { variables: Record<string, unknown> };
type Move = { from: string; to: string; step: 'start' | 'finish'; outcome: string };

export function campaignStageHandlers(input: { db: Pool; tenantId: string }) {
  const handler = (move: Move) => async (job: Job) => {
    const id = campaignIdOf(job.variables);
    await transaction(input.db, async (tx) => {
      const { rows } = await tx.query<{ status: string }>(
        'SELECT status FROM mktg.campaign WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
        [id, input.tenantId],
      );
      if (rows[0]?.status !== move.from) return;
      const row = await setStage(tx, id, { status: move.to });
      const step = { step: move.step, outcome: move.outcome, actorId: null };
      await addStep(tx, { tenantId: input.tenantId, campaignId: id, ...step });
      const action = `marketing.campaign.${move.step}`;
      await recordStage(tx, row, { actor: null, action, tenantId: input.tenantId });
    });
    return {};
  };
  return {
    'campaign.start': handler({
      from: 'scheduled',
      to: 'running',
      step: 'start',
      outcome: 'started',
    }),
    'campaign.finish': handler({
      from: 'running',
      to: 'completed',
      step: 'finish',
      outcome: 'completed',
    }),
  };
}
