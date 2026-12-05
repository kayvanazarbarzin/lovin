// Plain-text facts of a case for AI summaries and suggestions (T-306). Scoped like GET /cases/{id}:
// undefined when the caller may not view it.
import type { Access } from '@lavin/authz';
import type { Pool } from 'pg';
import { findCase, toCaseView } from './cases.ts';

export async function caseDigest(pool: Pool, access: Access, id: string) {
  const row = await findCase(pool, access, { id, permission: 'support.case.view' });
  if (!row) return undefined;
  const view = toCaseView(row);
  return [
    `case #${view.number}: ${view.title}`,
    `status: ${view.status}`,
    `severity: ${view.severity ?? 'unknown'}`,
    `source: ${view.source}`,
    `opened: ${view.created_at}`,
    ...(view.closed_at ? [`closed: ${view.closed_at}`] : []),
    ...(view.resolution ? [`resolution: ${view.resolution}`] : []),
  ].join('\n');
}
