import { grantsOf, type Access } from '@lavin/authz';
import {
  decisionGroups,
  evaluateDecision,
  fromDmnXml,
  fromWorkflowXml,
  simulateWorkflow,
  toBpmnXml,
  toDmnXml,
  validateDecisionTable,
  type SampleVariables,
} from '@lavin/bpmn';
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../../db.ts';
import { writeAudit } from '../audit/index.ts';
import { missingGroups } from '../crm/index.ts';
import * as repo from './repo.ts';
import type { Definition, DraftInput } from './schema.ts';

export interface Caller {
  access: Access;
  userId: string;
  correlationId: string;
}

export interface Target {
  id: string;
  permission: string;
}

export class DefinitionError extends Error {
  readonly status: 403 | 404 | 409 | 422 | 503;
  readonly code: string;

  constructor(status: DefinitionError['status'], code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export function audit(
  tx: PoolClient,
  caller: Caller,
  version: Definition,
  action: { name: string; outcome?: 'success' | 'error' },
) {
  return writeAudit(tx, {
    tenant_id: caller.access.tenantId,
    actor_id: caller.userId,
    actor_type: 'user',
    action: `bpm.definition.${action.name}`,
    entity_type: 'workflow_definition',
    entity_id: version.id,
    correlation_id: caller.correlationId,
    outcome: action.outcome ?? 'success',
    changes: { version: version.version, status: version.status },
  });
}

export async function lockedDefinition(tx: PoolClient, caller: Caller, target: Target) {
  const { access } = caller;
  const initial = await repo.findDefinition(tx, access, target.id, target.permission);
  if (!initial) throw new DefinitionError(404, 'DEFINITION_NOT_FOUND');
  await repo.lockKey(tx, access.tenantId, initial.key);
  const row = await repo.findDefinition(tx, access, target.id, target.permission);
  if (!row) throw new DefinitionError(404, 'DEFINITION_NOT_FOUND');
  return row;
}

export function conflict(): never {
  throw new DefinitionError(409, 'DEFINITION_STATE_CONFLICT');
}

export function saveDraft(pool: Pool, caller: Caller, input: DraftInput) {
  const { access } = caller;
  if (!grantsOf(access, 'bpm.definition.design')?.some((grant) => grant.length === 0))
    throw new DefinitionError(403, 'AUTHZ_DENIED');
  return transaction(pool, async (tx) => {
    await repo.lockKey(tx, access.tenantId, input.key);
    const row = await repo.insertDefinition(tx, access.tenantId, input);
    await audit(tx, caller, row, { name: 'draft' });
    return row;
  });
}

/** The normalized XML that will be deployed, or null when the source is invalid or unsupported. */
async function executableXml(row: repo.DefinitionRow): Promise<string | null> {
  if (row.kind === 'dmn') {
    const table = await fromDmnXml(row.xml).catch(() => null);
    return table && !validateDecisionTable(table).length ? toDmnXml(table) : null;
  }
  return fromWorkflowXml(row.xml, row.key)
    .then((design) => toBpmnXml(design))
    .catch(() => null);
}

/** Customer groups a decision table names that no live group has (T-538); none for BPMN. A table
 * with one is refused when validated and again when deployed (a group may go in between). */
export async function unknownGroups(tx: PoolClient, tenantId: string, kind: string, xml: string) {
  if (kind !== 'dmn') return [];
  return missingGroups(tx, tenantId, decisionGroups(await fromDmnXml(xml)));
}

/** BPMN: the path through the process; DMN: the decision key and the rule that matches. */
async function simulatedPath(row: Definition, xml: string, variables: SampleVariables) {
  if (row.kind === 'dmn') {
    const table = await fromDmnXml(xml);
    return [table.key, evaluateDecision(table, variables)?.rule ?? 'no_rule'];
  }
  return simulateWorkflow(await fromWorkflowXml(xml, row.key), variables);
}

export function validateDraft(pool: Pool, caller: Caller, target: Target) {
  return transaction(pool, async (tx) => {
    const row = await lockedDefinition(tx, caller, target);
    if (row.status !== 'draft' && row.status !== 'validated') conflict();
    const xml = await executableXml(row);
    const code = row.kind === 'dmn' ? 'INVALID_DMN' : 'INVALID_BPMN';
    if (!xml) return invalid(tx, caller, { row, action: 'validate', code });
    if ((await unknownGroups(tx, caller.access.tenantId, row.kind, xml)).length)
      return invalid(tx, caller, { row, action: 'validate', code: 'UNKNOWN_GROUP' });
    await repo.validateStored(tx, caller.access.tenantId, row.id, xml);
    const version = { ...row, status: 'validated' } as const;
    await audit(tx, caller, version, { name: 'validate' });
    return version;
  });
}

async function invalid(
  tx: PoolClient,
  caller: Caller,
  { row, action, code }: { row: Definition; action: string; code: string },
) {
  await audit(tx, caller, row, { name: action, outcome: 'error' });
  return new DefinitionError(422, code);
}

export function simulateDraft(
  pool: Pool,
  caller: Caller,
  target: Target,
  variables: SampleVariables,
) {
  return transaction(pool, async (tx) => {
    const row = await lockedDefinition(tx, caller, target);
    if (row.status !== 'validated' || !row.executable_xml) return conflict();
    let path: string[];
    try {
      path = await simulatedPath(row, row.executable_xml, variables);
    } catch {
      return invalid(tx, caller, { row, action: 'simulate', code: 'INVALID_SIMULATION' });
    }
    await repo.markSimulated(tx, caller.access.tenantId, row.id);
    await audit(tx, caller, row, { name: 'simulate' });
    return { path };
  });
}
