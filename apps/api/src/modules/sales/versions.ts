import { createEvent, writeOutbox } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';

export const DOCUMENT_CHANGED = 'sale.document.changed.v1';
export interface Snapshot {
  tenant_id: string;
  document_id: string;
  version: number;
  kind: 'quote' | 'contract';
  template_key: 'quote' | 'proposal' | 'contract';
  state: string;
  title: string;
  paragraphs: string[];
  discount_percent: string;
  created_at: Date;
  process_id: string | null;
  grant_id: string | null;
  expires_at: Date | null;
  /** The deal the document belongs to; none on versions issued before T-538. */
  deal_id: string | null;
}
export type Actor = { type: 'user' | 'service' | 'system'; id: string; correlationId: string };
type Database = Pick<ClientBase, 'query'>;
export const identity = (row: Snapshot) => [row.tenant_id, row.document_id, row.version];
export const MATCH = 'tenant_id=$1 AND document_id=$2 AND version=$3';
export const FIELDS =
  'tenant_id,document_id,version,kind,template_key,state,title,paragraphs,discount_percent,created_at,process_id,grant_id,expires_at,deal_id';

export async function recordState(tx: ClientBase, row: Snapshot, state: string, actor: Actor) {
  const payload = { document_id: row.document_id, version: row.version, state };
  await writeAudit(tx, {
    tenant_id: row.tenant_id,
    actor_type: actor.type,
    actor_id: actor.id,
    action: 'sale.document.' + state,
    entity_type: row.kind,
    entity_id: row.document_id,
    correlation_id: actor.correlationId,
    outcome: 'success',
    changes: payload,
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: row.tenant_id,
      event_type: DOCUMENT_CHANGED,
      schema_version: 1,
      aggregate_type: 'sales_document',
      aggregate_id: row.document_id,
      aggregate_version: row.version,
      correlation_id: actor.correlationId,
      actor: { type: actor.type, id: actor.id },
      payload,
    }),
  );
}

export async function latest(db: Database, tenant: string, id: string, lock = false) {
  const result = await db.query<Snapshot>(
    `SELECT ${FIELDS} FROM sale.document_version WHERE tenant_id=$1 AND document_id=$2
     ORDER BY version DESC LIMIT 1 ${lock ? 'FOR UPDATE' : ''}`,
    [tenant, id],
  );
  return result.rows[0];
}
