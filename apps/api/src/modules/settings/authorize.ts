// Shared by the settings routes: module options and the per-key authorization check.
import { changePermissions, type Kek, type SettingDefinition } from '@lavin/settings';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import { tenantWide, type Caller, type TestAction } from './service.ts';

export interface SettingsOptions {
  pool: Pool;
  audit: AuditStore;
  kek: Kek;
  definitions: readonly SettingDefinition[];
  testActions?: Record<string, TestAction>;
  testTimeoutMs?: number;
  /** `host:port` of internal services an endpoint test may reach (LAVIN_INTERNAL_HOSTS, T-350). */
  internalHosts?: readonly string[];
}

export interface Module {
  options: SettingsOptions;
  definitions: Map<string, SettingDefinition>;
}

type Request = FastifyRequest<{ Params: { key: string } }>;
type Action = 'admin.settings.change' | 'admin.settings.approve';

/** Route guard of change, test and rollback; `authorize` then checks the permissions of the key. */
export const CHANGE_GUARD = {
  permission: 'admin.settings.change',
  orPermission: 'ai.model.configure',
} as const;

/** The definition and caller when the caller may act on this key; otherwise an audited refusal. */
export async function authorize(
  module: Module,
  request: Request,
  reply: FastifyReply,
  action: Action,
) {
  const access = request.access;
  if (!access) throw new Error('permission guard did not run');
  const definition = module.definitions.get(request.params.key);
  if (!definition) {
    await sendProblem(request, reply, { status: 404, code: 'SETTING_UNKNOWN' });
    return null;
  }
  // The second approver needs approval authority, not the change rights of the author.
  const needed = action === 'admin.settings.approve' ? [action] : changePermissions(definition);
  const permitted = needed.every((permission) => tenantWide(access, permission));
  if (!permitted || !access.userId) {
    await sendDenied(module.options.audit, request, reply, { status: 403, action });
    return null;
  }
  const caller: Caller = { access, actorId: access.userId, correlationId: request.id };
  return { definition, caller };
}
