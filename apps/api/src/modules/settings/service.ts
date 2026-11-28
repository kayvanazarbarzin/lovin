// Setting changes (PRD §13): validate → test hook (outside any transaction) → second approver for
// critical keys → active. Every step is audited in the transaction that makes it; activation also
// writes setting.changed.v1 to the outbox. A failed test leaves the active version untouched (AT-14).
import { grantsOf, type Access } from '@lavin/authz';
import { createEvent, writeOutbox } from '@lavin/events';
import {
  activateVersion,
  activeVersion,
  findVersion,
  insertVersion,
  moveVersion,
  settingRef,
  valueSchema,
  type Environment,
  type SettingDefinition,
  type SettingRef,
  type ValueStatus,
  type Version,
} from '@lavin/settings';
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../../db.ts';
import { writeAudit } from '../audit/index.ts';
import type { ChangeResult } from './schema.ts';

export type TestResult = { ok: true } | { ok: false; reason: string };
/** A connection test. `reason` is a short code shown to the admin, never a secret or raw error. */
export type TestAction = (input: {
  key: string;
  value: unknown;
  tenantId: string;
  signal: AbortSignal;
}) => Promise<TestResult>;

export interface Caller {
  access: Access;
  actorId: string;
  correlationId: string;
}
export type Outcome =
  | { kind: 'done'; result: ChangeResult }
  | { kind: 'refused'; status: 403 | 404 | 409 | 412 | 422; code: string; detail?: string };

interface Context {
  pool: Pool;
  caller: Caller;
  definition: SettingDefinition;
  ref: SettingRef;
}

const REASON = /^[a-z][a-z0-9_]{0,63}$/;
const refused = (status: 403 | 404 | 409 | 412 | 422, code: string, detail?: string): Outcome => ({
  kind: 'refused',
  status,
  code,
  ...(detail ? { detail } : {}),
});
class PreconditionFailed extends Error {}

export function tenantWide(access: Access, permission: string): boolean {
  return grantsOf(access, permission)?.some((grant) => grant.length === 0) ?? false;
}

function context(pool: Pool, caller: Caller, definition: SettingDefinition, env: Environment) {
  return { pool, caller, definition, ref: settingRef(definition, caller.access.tenantId, env) };
}

async function record(
  tx: PoolClient,
  { caller, ref }: Context,
  change: { version: number; status: ValueStatus; action: string; failed?: boolean },
) {
  await writeAudit(tx, {
    tenant_id: caller.access.tenantId,
    actor_type: 'user',
    actor_id: caller.actorId,
    action: change.action,
    entity_type: 'setting',
    entity_id: ref.key,
    changes: { version: change.version, status: change.status },
    outcome: change.failed ? 'error' : 'success',
    correlation_id: caller.correlationId,
  });
}

async function publish(tx: PoolClient, { caller, definition, ref }: Context, version: Version) {
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: caller.access.tenantId,
      event_type: 'setting.changed.v1',
      schema_version: 1,
      aggregate_type: 'setting',
      aggregate_id: version.id,
      aggregate_version: version.version,
      correlation_id: caller.correlationId,
      actor: { type: 'user', id: caller.actorId },
      payload: {
        key: ref.key,
        version: version.version,
        environment: ref.environment,
        scope: definition.scope,
        requires_restart: definition.requiresRestart,
      },
    }),
  );
}

/** Critical keys wait for a second approver; others become active. Null when superseded. */
async function settle(
  tx: PoolClient,
  ctx: Context,
  version: Version,
  move: { from: ValueStatus; approvedBy?: string; replaced?: 'superseded' | 'rolled_back' },
): Promise<ChangeResult | null> {
  let status: 'active' | 'pending_approval' = 'active';
  if (ctx.definition.sensitivity === 'critical' && !move.approvedBy) {
    if (!(await moveVersion(tx, version.id, { from: move.from, to: 'pending_approval' })))
      return null;
    status = 'pending_approval';
  } else {
    const active = await activateVersion(tx, ctx.ref, version.id, {
      from: move.from,
      replaced: move.replaced ?? 'superseded',
      ...(move.approvedBy ? { approvedBy: move.approvedBy } : {}),
    });
    if (!active) return null;
    await publish(tx, ctx, active);
  }
  const action = move.approvedBy ? 'admin.settings.approve' : 'admin.settings.change';
  await record(tx, ctx, { version: version.version, status, action });
  return { key: ctx.ref.key, version: version.version, status };
}

async function propose(tx: PoolClient, ctx: Context, input: { value: unknown; expected: number }) {
  const status = ctx.definition.testAction ? 'testing' : 'draft';
  const version = await insertVersion(tx, ctx.ref, {
    value: input.value,
    actorId: ctx.caller.actorId,
    status,
  });
  const current = await activeVersion(tx, ctx.ref);
  if ((current?.version ?? 0) !== input.expected) throw new PreconditionFailed();
  return version;
}

async function runTest(ctx: Context, hook: TestAction | undefined, value: unknown, ms: number) {
  if (!hook) return { ok: false, reason: 'test_action_unavailable' } satisfies TestResult;
  const signal = AbortSignal.timeout(ms);
  const timeout = new Promise<TestResult>((resolve) =>
    signal.addEventListener('abort', () => resolve({ ok: false, reason: 'test_timeout' })),
  );
  const tenantId = ctx.caller.access.tenantId;
  try {
    const result = await Promise.race([
      hook({ key: ctx.ref.key, value, tenantId, signal }),
      timeout,
    ]);
    if (result.ok || REASON.test(result.reason)) return result;
    return { ok: false, reason: 'test_failed' } satisfies TestResult;
  } catch {
    return { ok: false, reason: 'test_error' } satisfies TestResult;
  }
}

export interface ChangeInput {
  definition: SettingDefinition;
  value: unknown;
  environment: Environment;
  /** Active version the caller saw (If-Match); 0 when the setting was never set. */
  expected: number;
}

export async function changeSetting(
  deps: { pool: Pool; testActions: Record<string, TestAction>; testTimeoutMs: number },
  caller: Caller,
  input: ChangeInput,
): Promise<Outcome> {
  const parsed = valueSchema(input.definition).safeParse(input.value);
  if (!parsed.success) return refused(422, 'VALIDATION_FAILED', parsed.error.issues[0]?.message);
  const ctx = context(deps.pool, caller, input.definition, input.environment);
  const proposal = { value: parsed.data, expected: input.expected };
  try {
    const version = await transaction(deps.pool, async (tx) => {
      const created = await propose(tx, ctx, proposal);
      if (!input.definition.testAction) return settle(tx, ctx, created, { from: 'draft' });
      await record(tx, ctx, { ...created, action: 'admin.settings.change' });
      return created;
    });
    if (!version || 'key' in version) return finish(version);
    const testAction = input.definition.testAction ?? '';
    const hook = Object.hasOwn(deps.testActions, testAction)
      ? deps.testActions[testAction]
      : undefined;
    const test = await runTest(ctx, hook, parsed.data, deps.testTimeoutMs);
    if (!test.ok) return failTest(ctx, version, test.reason);
    return finish(
      await transaction(deps.pool, (tx) => settle(tx, ctx, version, { from: 'testing' })),
    );
  } catch (error) {
    if (error instanceof PreconditionFailed) return refused(412, 'VERSION_CONFLICT');
    throw error;
  }
}

function finish(result: ChangeResult | null): Outcome {
  return result ? { kind: 'done', result } : refused(409, 'VERSION_CONFLICT');
}

async function failTest(ctx: Context, version: Version, reason: string): Promise<Outcome> {
  await transaction(ctx.pool, async (tx) => {
    if (await moveVersion(tx, version.id, { from: 'testing', to: 'failed' })) {
      const change = { version: version.version, status: 'failed' as const, failed: true };
      await record(tx, ctx, { ...change, action: 'admin.settings.change' });
    }
  });
  return refused(422, 'SETTING_TEST_FAILED', reason);
}

/** Validates a value and runs its test hook without storing anything (the admin's "test" button). */
export async function testSetting(
  deps: { pool: Pool; testActions: Record<string, TestAction>; testTimeoutMs: number },
  caller: Caller,
  input: Omit<ChangeInput, 'expected'>,
): Promise<TestResult | Outcome> {
  const parsed = valueSchema(input.definition).safeParse(input.value);
  if (!parsed.success) return refused(422, 'VALIDATION_FAILED', parsed.error.issues[0]?.message);
  const testAction = input.definition.testAction;
  if (!testAction) return refused(422, 'SETTING_TEST_UNAVAILABLE');
  const hook = Object.hasOwn(deps.testActions, testAction)
    ? deps.testActions[testAction]
    : undefined;
  const ctx = context(deps.pool, caller, input.definition, input.environment);
  return runTest(ctx, hook, parsed.data, deps.testTimeoutMs);
}

export async function approveSetting(
  pool: Pool,
  caller: Caller,
  input: { definition: SettingDefinition; version: number; environment: Environment },
): Promise<Outcome> {
  const ctx = context(pool, caller, input.definition, input.environment);
  return transaction(pool, async (tx) => {
    const pending = await findVersion(tx, ctx.ref, {
      version: input.version,
      status: 'pending_approval',
    });
    if (!pending) return refused(404, 'VERSION_NOT_FOUND');
    if (pending.actor_id === caller.actorId) return refused(403, 'SECOND_APPROVER_REQUIRED');
    return finish(
      await settle(tx, ctx, pending, { from: 'pending_approval', approvedBy: caller.actorId }),
    );
  });
}

/** Stores a once-active value as a new version; critical keys still need a second approver. */
export async function rollbackSetting(
  pool: Pool,
  caller: Caller,
  input: { definition: SettingDefinition; toVersion: number; environment: Environment },
): Promise<Outcome> {
  const ctx = context(pool, caller, input.definition, input.environment);
  return transaction(pool, async (tx) => {
    const target = await findVersion(tx, ctx.ref, { version: input.toVersion, wasActive: true });
    if (!target) return refused(404, 'VERSION_NOT_FOUND');
    const parsed = valueSchema(input.definition).safeParse(target.value);
    if (!parsed.success) return refused(422, 'VALIDATION_FAILED', 'value no longer valid');
    const created = await insertVersion(tx, ctx.ref, {
      value: parsed.data,
      actorId: caller.actorId,
      status: 'draft',
    });
    return finish(await settle(tx, ctx, created, { from: 'draft', replaced: 'rolled_back' }));
  });
}
