// Request and response shapes of /eval/suites (T-402).
import { z } from 'zod';
import { caseInput, MAX_CASES, turn } from './cases.ts';
import type { SuiteRow, VersionRow } from './suites.ts';

export const idParams = z.object({ id: z.guid() });
export const versionParams = z.object({ id: z.guid(), number: z.coerce.number().int().min(1) });
export const ifMatch = z.object({ 'if-match': z.string().regex(/^(W\/)?"?\d{1,15}"?$/) });
export const versionOf = (header: string) => Number(header.replace(/\D/g, ''));

export const suiteCreate = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/),
  name: z.string().trim().min(1).max(200),
  business_unit_id: z.guid(),
});

export const versionCreate = z.object({
  note: z.string().trim().max(500).default(''),
  /** `json` when the cases come from a JSON file the UI read; `manual` for the case editor. */
  source: z.enum(['manual', 'json']).default('manual'),
  cases: z.array(caseInput).min(1).max(MAX_CASES),
});

export const suiteView = z.object({
  id: z.guid(),
  key: z.string(),
  name: z.string(),
  business_unit_id: z.guid(),
  owner_id: z.guid(),
  current_version: z.int(),
  case_count: z.int(),
  version: z.int(),
  created_at: z.date(),
  updated_at: z.date(),
});

export const versionView = z.object({
  number: z.int(),
  source: z.enum(['manual', 'json', 'csv', 'production']),
  note: z.string(),
  case_count: z.int(),
  created_by: z.guid(),
  created_at: z.date(),
});

export const suiteDetail = suiteView.extend({ versions: z.array(versionView) });

export const caseView = z.object({
  key: z.string(),
  category: z.string(),
  turns: z.array(turn),
  expected: z.string(),
  failure_signals: z.array(z.string()),
  must_include: z.array(z.string()),
  must_not_include: z.array(z.string()),
  weight: z.number(),
  expected_sources: z.array(z.guid()),
});

export const versionDetail = versionView.extend({ cases: z.array(caseView) });

export const toSuiteView = (row: SuiteRow) => ({
  ...row,
  case_count: row.case_count ?? 0,
  version: Number(row.version),
});

export const toVersionView = (row: VersionRow) => ({
  number: row.number,
  source: row.source,
  note: row.note,
  case_count: row.case_count,
  created_by: row.created_by,
  created_at: row.created_at,
});
