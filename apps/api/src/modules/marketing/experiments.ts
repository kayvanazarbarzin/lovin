// A/B experiments (T-510, MKT-009, behind `feature.marketing.experiments`): stored per campaign and
// seen and edited with it (`marketing.campaign.view|edit`). Created as a draft on one touchpoint
// (target touchpoint_text, metric click) or one lead form (landing_headline | form_cta, metric
// submission) with 2–4 variants whose weights sum to 100 and one baseline; started (one running
// experiment per touchpoint and per form); stopped by the stopping rule (experiment-stop.ts) or by
// hand. Start and stop write an audit row and `marketing.experiment.started|stopped.v1`.
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import { findCampaign } from './campaigns.ts';
import { recordChange, type Actor } from './records.ts';

export const FEATURE = 'feature.marketing.experiments' as const;
export const TARGETS = ['touchpoint_text', 'landing_headline', 'form_cta'] as const;
export type Target = (typeof TARGETS)[number];

export interface VariantRow {
  id: string;
  key: string;
  text: string;
  weight: number;
  is_baseline: boolean;
}

export interface ExperimentRow {
  id: string;
  tenant_id: string;
  campaign_id: string;
  touchpoint_id: string | null;
  lead_form_id: string | null;
  name: string;
  target: Target;
  metric: 'click' | 'submission';
  min_sample: number;
  max_days: number;
  significance: string;
  status: 'draft' | 'running' | 'stopped';
  started_at: Date | null;
  stopped_at: Date | null;
  stop_reason: 'sample_reached' | 'max_duration' | 'manual' | null;
  result: Record<string, unknown> | null;
  created_at: Date;
  version: string;
}

export const COLUMNS = `x.id, x.tenant_id, x.campaign_id, x.touchpoint_id, x.lead_form_id, x.name,
  x.target, x.metric, x.min_sample, x.max_days, x.significance::text AS significance, x.status,
  x.started_at, x.stopped_at, x.stop_reason, x.result, x.created_at, x.version`;

export async function variantsOf(db: Queryable, experimentId: string) {
  const { rows } = await db.query<VariantRow>(
    `SELECT id, key, text, weight, is_baseline FROM mktg.experiment_variant
      WHERE experiment_id = $1 ORDER BY key`,
    [experimentId],
  );
  return rows;
}

export async function listExperiments(db: Queryable, campaignId: string) {
  const { rows } = await db.query<ExperimentRow>(
    `SELECT ${COLUMNS} FROM mktg.experiment x WHERE x.campaign_id = $1
      ORDER BY x.created_at DESC, x.id LIMIT 100`,
    [campaignId],
  );
  return rows;
}

/** An experiment whose campaign the caller holds `permission` on (locked for an edit). */
export async function findExperiment(
  db: Queryable,
  actor: Pick<Actor, 'access'>,
  input: { id: string; permission: string; lock?: boolean },
) {
  const { rows } = await db.query<ExperimentRow>(
    `SELECT ${COLUMNS} FROM mktg.experiment x WHERE x.id = $1 AND x.tenant_id = $2
      ${input.lock ? 'FOR UPDATE' : ''}`,
    [input.id, actor.access.tenantId],
  );
  const row = rows[0];
  if (!row) return undefined;
  const campaign = await findCampaign(db, actor.access, {
    id: row.campaign_id,
    permission: input.permission,
  });
  return campaign ? row : undefined;
}

export interface ExperimentInput {
  campaignId: string;
  name: string;
  target: Target;
  subjectId: string;
  minSample: number;
  maxDays: number;
  significance: number;
  variants: { key: string; text: string; weight: number; baseline: boolean }[];
}

/** Whether the touchpoint or lead form belongs to the campaign. */
async function subjectFits(tx: ClientBase, input: ExperimentInput) {
  const table = input.target === 'touchpoint_text' ? 'mktg.touchpoint' : 'mktg.lead_form';
  const { rows } = await tx.query(`SELECT 1 FROM ${table} WHERE id = $1 AND campaign_id = $2`, [
    input.subjectId,
    input.campaignId,
  ]);
  return rows.length === 1;
}

async function insertVariants(tx: ClientBase, row: ExperimentRow, input: ExperimentInput) {
  for (const variant of input.variants)
    await tx.query(
      `INSERT INTO mktg.experiment_variant (tenant_id, experiment_id, key, text, weight, is_baseline)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [row.tenant_id, row.id, variant.key, variant.text, variant.weight, variant.baseline],
    );
}

export async function createExperiment(tx: ClientBase, actor: Actor, input: ExperimentInput) {
  const campaign = await findCampaign(tx, actor.access, {
    id: input.campaignId,
    permission: 'marketing.campaign.edit',
  });
  if (!campaign) return 'missing' as const;
  if (!(await subjectFits(tx, input))) return 'unknown_subject' as const;
  const touchpoint = input.target === 'touchpoint_text';
  const { rows } = await tx.query<ExperimentRow>(
    `INSERT INTO mktg.experiment AS x (tenant_id, business_unit_id, campaign_id, touchpoint_id,
       lead_form_id, name, target, metric, min_sample, max_days, significance, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING ${COLUMNS}`,
    [
      actor.access.tenantId,
      campaign.business_unit_id,
      campaign.id,
      touchpoint ? input.subjectId : null,
      touchpoint ? null : input.subjectId,
      input.name,
      input.target,
      touchpoint ? 'click' : 'submission',
      input.minSample,
      input.maxDays,
      input.significance,
      actor.actorId,
    ],
  );
  const row = rows[0] as ExperimentRow;
  await insertVariants(tx, row, input);
  await recordChange(tx, actor, {
    entity: 'experiment',
    kind: 'created',
    id: row.id,
    version: 1,
    payload: { experiment_id: row.id, campaign_id: row.campaign_id, target: row.target },
    changes: { status: 'draft' },
  });
  return row;
}

/** Draft → running; refused when another experiment already runs on the same subject. */
export async function startExperiment(tx: ClientBase, actor: Actor, row: ExperimentRow) {
  if (row.status !== 'draft') return 'not_draft' as const;
  const busy = await tx.query(
    `SELECT 1 FROM mktg.experiment WHERE status = 'running'
       AND (touchpoint_id = $1 OR lead_form_id = $2)`,
    [row.touchpoint_id, row.lead_form_id],
  );
  if (busy.rows.length) return 'subject_busy' as const;
  const { rows } = await tx.query<ExperimentRow>(
    `UPDATE mktg.experiment AS x SET status = 'running', started_at = now(), updated_at = now(),
       version = x.version + 1 WHERE x.id = $1 RETURNING ${COLUMNS}`,
    [row.id],
  );
  const started = rows[0] as ExperimentRow;
  await recordChange(tx, actor, {
    entity: 'experiment',
    kind: 'started',
    id: row.id,
    version: Number(started.version),
    payload: {
      experiment_id: row.id,
      campaign_id: row.campaign_id,
      started_at: started.started_at,
    },
    changes: { status: 'running' },
  });
  return started;
}
