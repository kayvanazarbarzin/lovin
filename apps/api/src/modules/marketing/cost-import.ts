// A cost CSV import (T-329): the file is read and checked row by row (format, then each row's
// campaign in the caller's edit scope, touchpoint of that campaign and currency); only a file
// without a single problem is saved, in one transaction under one import id.
import type { Queryable } from '@lavin/events';
import type { Pool } from 'pg';
import { transaction } from '../../db.ts';
import { CsvSyntaxError } from '../../csv.ts';
import { readCostCsv, type CostIssue, type CostRow as CsvCostRow } from './cost-csv.ts';
import {
  auditCosts,
  checkCost,
  insertCosts,
  newImportId,
  type CampaignCache,
  type CostRefusal,
} from './costs.ts';
import type { Actor } from './records.ts';

export type { CostIssue } from './cost-csv.ts';

const REFUSAL_COLUMNS: Record<CostRefusal, string> = {
  unknown_campaign: 'campaign_id',
  unknown_touchpoint: 'touchpoint_id',
  currency_mismatch: 'currency',
};

async function tenantTimeZone(db: Queryable, tenantId: string) {
  const { rows } = await db.query<{ timezone: string }>(
    'SELECT timezone FROM orgs.tenant WHERE id = $1',
    [tenantId],
  );
  return rows[0]?.timezone ?? 'Asia/Tehran';
}

/** A file that is not CSV at all (an unterminated quote) is one problem on the row it starts. */
function readFile(text: string, timeZone: string) {
  try {
    return readCostCsv(text, timeZone);
  } catch (error) {
    if (!(error instanceof CsvSyntaxError)) throw error;
    return { rows: [], issues: [{ line: error.line, column: '', code: 'invalid_csv' }] };
  }
}

async function saveRows(pool: Pool, actor: Actor, rows: CsvCostRow[]) {
  return transaction(pool, async (tx) => {
    const cache: CampaignCache = new Map();
    const entries = [];
    const issues: CostIssue[] = [];
    for (const cost of rows) {
      const checked = await checkCost(tx, actor.access, { cost, cache });
      if ('campaign' in checked) entries.push({ cost, campaign: checked.campaign });
      else
        issues.push({
          line: cost.line,
          column: REFUSAL_COLUMNS[checked.refusal],
          code: checked.refusal,
        });
    }
    if (issues.length) return { issues };
    const importId = newImportId();
    const saved = await insertCosts(tx, actor, { entries, importId });
    await auditCosts(tx, actor, { rows: saved, importId });
    return { importId, entries: saved.length };
  });
}

export async function importCosts(pool: Pool, actor: Actor, text: string) {
  const read = readFile(text, await tenantTimeZone(pool, actor.access.tenantId));
  if (read.issues.length) return { issues: read.issues };
  return saveRows(pool, actor, read.rows);
}
