import { scopeFilter, type Access } from '@lavin/authz';
import type { Pool } from 'pg';
import type { Definition, DraftInput } from './schema.ts';

type Database = Pick<Pool, 'query'>;
const PUBLIC = 'id, key, kind, version, status';
const PRIVATE = `${PUBLIC}, xml, executable_xml, requested_by, approved_by, simulated_at, rollback_of`;
export type DefinitionRow = Definition & {
  xml: string;
  executable_xml: string | null;
  requested_by: string | null;
  approved_by: string | null;
  simulated_at: Date | null;
  rollback_of: string | null;
};

export async function listDefinitions(db: Database, access: Access) {
  const scope = scopeFilter(access, 'bpm.definition.view', { columns: { tenant: 'tenant_id' } });
  return (
    await db.query<Definition>(
      `SELECT ${PUBLIC} FROM task.workflow_definition WHERE ${scope.text} ORDER BY key, version DESC`,
      scope.values,
    )
  ).rows;
}

export async function findDefinition(db: Database, access: Access, id: string, permission: string) {
  const scope = scopeFilter(access, permission, {
    columns: { tenant: 'tenant_id' },
    firstParameter: 2,
  });
  return (
    await db.query<DefinitionRow>(
      `SELECT ${PRIVATE} FROM task.workflow_definition WHERE id = $1 AND ${scope.text}`,
      [id, ...scope.values],
    )
  ).rows[0];
}

export async function lockKey(db: Database, tenantId: string, key: string) {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    JSON.stringify(['workflow-definition', tenantId, key]),
  ]);
}

export async function insertDefinition(db: Database, tenantId: string, draft: DraftInput) {
  const { rows } = await db.query<Definition>(
    `INSERT INTO task.workflow_definition (tenant_id, key, kind, version, xml)
     SELECT $1, $2, $3, coalesce(max(version),0) + 1, $4
       FROM task.workflow_definition WHERE tenant_id = $1 AND key = $2
     RETURNING ${PUBLIC}`,
    [tenantId, draft.key, draft.kind, draft.xml],
  );
  return rows[0] as Definition;
}

export async function validateStored(db: Database, tenantId: string, id: string, xml: string) {
  await db.query(
    `UPDATE task.workflow_definition SET status = 'validated', executable_xml = $3, simulated_at = NULL
      WHERE tenant_id = $1 AND id = $2`,
    [tenantId, id, xml],
  );
}

export async function markSimulated(db: Database, tenantId: string, id: string) {
  await db.query(
    'UPDATE task.workflow_definition SET simulated_at = now() WHERE tenant_id = $1 AND id = $2',
    [tenantId, id],
  );
}

export async function versionWithStatus(
  db: Database,
  tenantId: string,
  key: string,
  status: Definition['status'],
) {
  return (
    await db.query<DefinitionRow>(
      `SELECT ${PRIVATE} FROM task.workflow_definition WHERE tenant_id = $1 AND key = $2 AND status = $3`,
      [tenantId, key, status],
    )
  ).rows[0];
}

export async function findRequest(db: Database, tenantId: string, actor: string, key: string) {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    JSON.stringify(['workflow-definition-request', tenantId, actor, key]),
  ]);
  return (
    await db.query<{ id: string }>(
      'SELECT id FROM task.workflow_definition WHERE tenant_id = $1 AND requested_by = $2 AND request_key = $3',
      [tenantId, actor, key],
    )
  ).rows[0];
}

type DeploymentRequest = { id: string; actor: string; key?: string; rollback?: DefinitionRow };
export async function requestDeployment(
  db: Database,
  tenantId: string,
  request: DeploymentRequest,
) {
  const { id, actor, key, rollback } = request;
  const { rows } = await db.query<Definition>(
    `UPDATE task.workflow_definition
        SET status = 'pending_approval', requested_by = $3,
            rollback_of = $4, executable_xml = coalesce($5, executable_xml),
            simulated_at = coalesce($6, simulated_at), request_key = $7
      WHERE tenant_id = $1 AND id = $2 RETURNING ${PUBLIC}`,
    [
      tenantId,
      id,
      actor,
      rollback?.id ?? null,
      rollback?.executable_xml ?? null,
      rollback?.simulated_at ?? null,
      key ?? null,
    ],
  );
  return rows[0] as Definition;
}

export async function saveApprover(db: Database, tenantId: string, id: string, actor: string) {
  await db.query(
    'UPDATE task.workflow_definition SET approved_by = $3 WHERE tenant_id = $1 AND id = $2',
    [tenantId, id, actor],
  );
}

export async function activateDeployment(
  db: Database,
  tenantId: string,
  row: DefinitionRow,
  deploymentId: string,
) {
  await db.query(
    `UPDATE task.workflow_definition SET status = 'retired'
      WHERE tenant_id = $1 AND key = $2 AND status = 'deployed'`,
    [tenantId, row.key],
  );
  const { rows } = await db.query<Definition>(
    `UPDATE task.workflow_definition SET status = 'deployed', deployment_id = $3
      WHERE tenant_id = $1 AND id = $2 RETURNING ${PUBLIC}`,
    [tenantId, row.id, deploymentId],
  );
  return rows[0] as Definition;
}
