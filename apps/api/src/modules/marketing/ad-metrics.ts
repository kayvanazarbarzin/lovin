// Daily ad figures (T-505, MKT-008): spend, impressions and clicks per ad set and day, written by a
// platform CSV import or typed in by hand. A figure for an ad set and day that already has one
// replaces it only when something differs, so importing the same file again changes nothing. An
// import is checked whole first (format, then every ad set known for the account and editable by
// the caller, currency) and saved all or nothing, with one audit row.
import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../../db.ts';
import { CsvSyntaxError } from '../../csv.ts';
import { readAdCsv, type AdIssue, type AdRow } from './ad-csv.ts';
import type { Label } from './ad-platforms.ts';
import { audit, type AdAccountRow } from './ads.ts';
import { campaignScope } from './campaigns.ts';
import { EDIT, type Actor } from './records.ts';

export interface Figure {
  adSetId: string;
  day: string;
  spend: string;
  impressions: number;
  clicks: number;
  label: Label;
  source: string;
}

/** Who writes figures: a user (import, hand entry) or the connector pull (no user). */
export interface FigureWriter {
  tenantId: string;
  userId: string | null;
}

export const writerOf = (actor: Actor): FigureWriter => ({
  tenantId: actor.access.tenantId,
  userId: actor.actorId,
});

/** Writes figures; returns how many rows were added or changed. */
export async function saveFigures(
  tx: PoolClient,
  writer: FigureWriter,
  input: { figures: Figure[]; importId: string | null },
) {
  let changed = 0;
  for (const figure of input.figures) {
    const { rowCount } = await tx.query(
      `INSERT INTO mktg.ad_metric AS m (tenant_id, ad_set_id, day, spend, impressions, clicks,
         label, source, import_id, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (ad_set_id, day) DO UPDATE SET spend = EXCLUDED.spend,
         impressions = EXCLUDED.impressions, clicks = EXCLUDED.clicks, label = EXCLUDED.label,
         source = EXCLUDED.source, import_id = EXCLUDED.import_id,
         updated_by = EXCLUDED.updated_by, updated_at = now()
       WHERE (m.spend, m.impressions, m.clicks, m.label, m.source)
             IS DISTINCT FROM (EXCLUDED.spend, EXCLUDED.impressions, EXCLUDED.clicks,
                               EXCLUDED.label, EXCLUDED.source)`,
      [
        writer.tenantId,
        figure.adSetId,
        figure.day,
        figure.spend,
        figure.impressions,
        figure.clicks,
        figure.label,
        figure.source,
        input.importId,
        writer.userId,
      ],
    );
    changed += rowCount ?? 0;
  }
  return changed;
}

/** Ad sets of the account by platform id, only those whose campaign the caller may edit. */
async function editableSets(tx: PoolClient, actor: Actor, accountId: string) {
  const scope = campaignScope(actor.access, EDIT, 2);
  const { rows } = await tx.query<{ id: string; external_id: string }>(
    `SELECT s.id, s.external_id FROM mktg.ad_set s JOIN mktg.campaign c ON c.id = s.campaign_id
      WHERE s.ad_account_id = $1 AND ${scope.text}`,
    [accountId, ...scope.values],
  );
  return new Map(rows.map((row) => [row.external_id, row.id]));
}

function figuresOf(rows: AdRow[], input: { sets: Map<string, string>; account: AdAccountRow }) {
  const issues: AdIssue[] = [];
  const source = input.account.platform === 'other' ? 'csv' : `csv:${input.account.platform}`;
  const figures: Figure[] = [];
  for (const row of rows) {
    const adSetId = input.sets.get(row.externalId);
    if (!adSetId) issues.push({ line: row.line, column: 'ad_set_id', code: 'unknown_ad_set' });
    if (row.currency && row.currency !== input.account.currency)
      issues.push({ line: row.line, column: 'currency', code: 'currency_mismatch' });
    if (!adSetId) continue;
    const label: Label = row.estimated ? 'estimated' : 'import';
    figures.push({ ...row, adSetId, label, source });
  }
  return { figures, issues };
}

function readFile(account: AdAccountRow, text: string) {
  try {
    return readAdCsv(account.platform, text);
  } catch (error) {
    if (!(error instanceof CsvSyntaxError)) throw error;
    return { rows: [], issues: [{ line: error.line, column: '', code: 'invalid_csv' }] };
  }
}

export async function importFigures(
  pool: Pool,
  actor: Actor,
  input: { account: AdAccountRow; text: string },
) {
  const read = readFile(input.account, input.text);
  if (read.issues.length) return { issues: read.issues };
  return transaction(pool, async (tx) => {
    const sets = await editableSets(tx, actor, input.account.id);
    const { figures, issues } = figuresOf(read.rows, { sets, account: input.account });
    if (issues.length) return { issues };
    const importId = randomUUID();
    const changed = await saveFigures(tx, writerOf(actor), { figures, importId });
    const file = createHash('sha256').update(input.text).digest('hex');
    await audit(tx, actor, {
      action: 'marketing.ad_metric.import',
      id: importId,
      changes: { ad_account_id: input.account.id, rows: figures.length, changed, sha256: file },
    });
    return { importId, rows: figures.length, changed };
  });
}
