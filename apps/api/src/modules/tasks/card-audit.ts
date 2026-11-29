import type { PoolClient } from 'pg';
import { writeAudit } from '../audit/index.ts';
import type { Card } from './guard.ts';

export function auditCardChange(
  tx: PoolClient,
  card: Card,
  change: { action: string; correlationId: string; relatedId: string },
) {
  return writeAudit(tx, {
    tenant_id: card.access.tenantId,
    actor_type: 'user',
    actor_id: card.userId,
    action: change.action,
    entity_type: 'task',
    entity_id: card.task.id,
    changes: { related_id: change.relatedId },
    outcome: 'success',
    correlation_id: change.correlationId,
  });
}
