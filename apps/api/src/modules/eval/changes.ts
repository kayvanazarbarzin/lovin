// Audit row + `eval.suite.changed.v1` in the caller's transaction for every golden-set change.
import type { Access } from '@lavin/authz';
import { createEvent, writeOutbox } from '@lavin/events';
import type { FastifyRequest } from 'fastify';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';

export interface Actor {
  access: Access;
  actorId: string;
  correlationId: string;
}

/** The acting user, or null for a principal without a profile (refused by the caller). */
export function actorOf(request: FastifyRequest): Actor | null {
  const access = request.access as Access;
  return access.userId ? { access, actorId: access.userId, correlationId: request.id } : null;
}

interface SuiteChange {
  suite: {
    id: string;
    key: string;
    business_unit_id: string;
    current_version: number;
    case_count: number | null;
    version: string;
  };
  change: 'created' | 'version_added';
  source?: 'manual' | 'json' | 'csv' | 'production';
}

export async function recordSuiteChange(tx: ClientBase, actor: Actor, input: SuiteChange) {
  const { suite } = input;
  await writeAudit(tx, {
    tenant_id: actor.access.tenantId,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: 'eval.suite.edit',
    entity_type: 'eval.suite',
    entity_id: suite.id,
    changes: input.source
      ? {
          version: suite.current_version,
          case_count: suite.case_count,
          import_format: input.source,
        }
      : { version: suite.current_version },
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: actor.access.tenantId,
      event_type: 'eval.suite.changed.v1',
      schema_version: 1,
      aggregate_type: 'eval_suite',
      aggregate_id: suite.id,
      aggregate_version: Number(suite.version),
      correlation_id: actor.correlationId,
      actor: { type: 'user', id: actor.actorId },
      payload: {
        suite_id: suite.id,
        key: suite.key,
        business_unit_id: suite.business_unit_id,
        current_version: suite.current_version,
        change: input.change,
      },
    }),
  );
}
