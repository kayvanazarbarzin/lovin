import { randomBytes } from 'node:crypto';
import { readSecret, storeSecret, type Kek } from '@lavin/settings';
import type { PoolClient } from 'pg';
import {
  parseDocumentLink,
  authenticDocumentLink,
  signDocumentLink,
  DOCUMENT_LINK_SECRET,
  LINK_LIFETIME_MS,
} from './document-link.ts';
import { conflict, DocumentError, missing } from './documents.ts';
import { FIELDS, identity, MATCH, recordState, type Actor, type Snapshot } from './versions.ts';

async function signingKey(tx: PoolClient, kek: Kek, tenantId: string) {
  const address = { tenantId, name: DOCUMENT_LINK_SECRET };
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
    tenantId + DOCUMENT_LINK_SECRET,
  ]);
  const stored = await readSecret(tx, kek, address);
  if (stored) return stored;
  const secret = randomBytes(32).toString('base64url');
  await storeSecret(tx, kek, address, secret);
  return secret;
}

export async function sendVersion(
  tx: PoolClient,
  kek: Kek,
  row: Snapshot,
  delivery: { actor: Actor; lifetime: number },
) {
  if (!['ready', 'sent', 'viewed'].includes(row.state)) return conflict();
  const key = await signingKey(tx, kek, row.tenant_id);
  if (row.state === 'ready') {
    const result = await tx.query<Snapshot>(
      `UPDATE sale.document_version SET state='sent',grant_id=gen_random_uuid(),
      expires_at=date_trunc('milliseconds',clock_timestamp()) + $4::bigint * interval '1 millisecond'
      WHERE ${MATCH} AND pdf IS NOT NULL RETURNING ${FIELDS}`,
      [...identity(row), Math.min(delivery.lifetime * 1000, LINK_LIFETIME_MS)],
    );
    if (!result.rows[0]) return conflict();
    row = result.rows[0];
    await recordState(tx, row, 'sent', delivery.actor);
  }
  if (!row.grant_id || !row.expires_at || row.expires_at.getTime() <= Date.now())
    throw new DocumentError(410, 'DOCUMENT_LINK_GONE');
  const token = signDocumentLink(key, { ...row, id: row.grant_id, expires_at: row.expires_at });
  return {
    url: '/api/v1/public/sales/documents/' + token,
    expires_at: row.expires_at.toISOString(),
  };
}

export async function useLink(
  tx: PoolClient,
  kek: Kek,
  token: string,
  request: { accept: boolean; correlationId: string },
) {
  const parts = parseDocumentLink(token);
  if (!parts) return missing();
  const resultRow = await tx.query<Snapshot>(
    `SELECT ${FIELDS} FROM sale.document_version WHERE grant_id=$1 FOR UPDATE`,
    [parts.id],
  );
  const row = resultRow.rows[0];
  if (!row?.expires_at) return missing();
  const key = await readSecret(tx, kek, { tenantId: row.tenant_id, name: DOCUMENT_LINK_SECRET });
  if (
    !key ||
    !authenticDocumentLink(
      key,
      { ...row, id: parts.id, expires_at: row.expires_at },
      parts.signature,
    )
  )
    return missing();
  const state = request.accept ? 'accepted' : 'viewed';
  const result = await tx.query<{ pdf: Buffer }>(
    `UPDATE sale.document_version SET state=$2,
    accepted_at=CASE WHEN $2='accepted' THEN clock_timestamp() ELSE NULL END
    WHERE grant_id=$1 AND state IN ('sent','viewed') AND expires_at>clock_timestamp() RETURNING pdf`,
    [parts.id, state],
  );
  if (!result.rows[0]) throw new DocumentError(410, 'DOCUMENT_LINK_GONE');
  if (row.state !== state)
    await recordState(tx, row, state, {
      type: 'system',
      id: 'customer-link',
      correlationId: request.correlationId,
    });
  return result.rows[0].pdf;
}
