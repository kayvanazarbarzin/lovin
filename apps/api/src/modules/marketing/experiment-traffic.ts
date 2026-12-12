// A/B experiment traffic from the public routes (T-510): a visitor or contact id (8–128 letters,
// digits, `-` or `_`) is hashed with the experiment id and assigned a variant; the first view of a
// running experiment records one exposure (only the hash is kept) and may trigger the stopping
// rule; a click on the touchpoint's short link or a form submission converts an exposed subject
// once. A stopped experiment serves its winner (else the baseline) and records nothing. Nothing
// happens while the tenant's `feature.marketing.experiments` is off.
import { isFeatureEnabled } from '@lavin/settings';
import type { Pool } from 'pg';
import { assignIndex, subjectHash } from './experiment-stats.ts';
import { stopIfDue } from './experiment-stop.ts';
import {
  COLUMNS,
  FEATURE,
  variantsOf,
  type ExperimentRow,
  type VariantRow,
} from './experiments.ts';

export const SUBJECT = /^[A-Za-z0-9_-]{8,128}$/u;

async function enabled(pool: Pool, row: ExperimentRow | undefined) {
  return row && (await isFeatureEnabled(pool, row.tenant_id, FEATURE)) ? row : undefined;
}

/** The newest running (else stopped) experiment of a lead form. */
export async function formExperiment(pool: Pool, formId: string) {
  const { rows } = await pool.query<ExperimentRow>(
    `SELECT ${COLUMNS} FROM mktg.experiment x WHERE x.lead_form_id = $1 AND x.status <> 'draft'
      ORDER BY (x.status = 'running') DESC, x.started_at DESC LIMIT 1`,
    [formId],
  );
  return enabled(pool, rows[0]);
}

/** The running experiment on the touchpoint of a short link. */
export async function linkExperiment(pool: Pool, code: string) {
  const { rows } = await pool.query<ExperimentRow>(
    `SELECT ${COLUMNS} FROM mktg.experiment x JOIN mktg.short_link l ON l.touchpoint_id = x.touchpoint_id
      WHERE l.code = $1 AND x.status = 'running'`,
    [code],
  );
  return enabled(pool, rows[0]);
}

/** A started touchpoint-text experiment by id (the public variant route). */
export async function publicExperiment(pool: Pool, id: string) {
  const { rows } = await pool.query<ExperimentRow>(
    `SELECT ${COLUMNS} FROM mktg.experiment x
      WHERE x.id = $1 AND x.target = 'touchpoint_text' AND x.status <> 'draft'`,
    [id],
  );
  return enabled(pool, rows[0]);
}

/** The variant a stopped experiment keeps showing: its winner, else the baseline. */
function settledVariant(row: ExperimentRow, variants: VariantRow[]) {
  const winner = row.result?.['winner'];
  return (
    variants.find((variant) => variant.key === winner) ??
    (variants.find((variant) => variant.is_baseline) as VariantRow)
  );
}

const DAY_MS = 86_400_000;
const expired = (row: ExperimentRow) =>
  row.started_at !== null && row.started_at.getTime() + row.max_days * DAY_MS <= Date.now();

/** The subject's variant; records its first exposure while the experiment runs. */
export async function expose(pool: Pool, row: ExperimentRow, subject: string | undefined) {
  const variants = await variantsOf(pool, row.id);
  const current = row.status === 'running' && expired(row) ? await stopIfDue(pool, row.id) : null;
  if (current) return settledVariant(current, variants);
  if (row.status !== 'running' || !subject || !SUBJECT.test(subject))
    return settledVariant(row, variants);
  const hash = subjectHash(row.id, subject);
  const variant = variants[
    assignIndex(
      hash,
      variants.map((item) => item.weight),
    )
  ] as VariantRow;
  const inserted = await pool.query(
    `INSERT INTO mktg.experiment_exposure (experiment_id, subject_hash, tenant_id, variant_id)
     VALUES ($1, $2, $3, $4) ON CONFLICT (experiment_id, subject_hash) DO NOTHING`,
    [row.id, hash, row.tenant_id, variant.id],
  );
  if (inserted.rowCount) await stopIfDue(pool, row.id);
  return variant;
}

/** Converts an exposed subject of a running experiment once. */
export async function convert(pool: Pool, row: ExperimentRow, subject: string | undefined) {
  if (row.status !== 'running' || !subject || !SUBJECT.test(subject)) return false;
  const { rowCount } = await pool.query(
    `UPDATE mktg.experiment_exposure SET converted_at = now()
      WHERE experiment_id = $1 AND subject_hash = $2 AND converted_at IS NULL`,
    [row.id, subjectHash(row.id, subject)],
  );
  return rowCount === 1;
}

/** What the public form shows a visitor of an experiment on it (null: no experiment). */
export async function formVariant(pool: Pool, formId: string, visitor: string | undefined) {
  const row = await formExperiment(pool, formId);
  if (!row) return null;
  const variant = await expose(pool, row, visitor);
  const override = row.target === 'form_cta' ? { cta: variant.text } : { headline: variant.text };
  return { id: row.id, variant: variant.key, ...override };
}
