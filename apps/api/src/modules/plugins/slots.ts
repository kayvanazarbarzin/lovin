// Which plugin frames a user gets in a slot (T-547). Only plugins enabled for the tenant, with an
// origin for their pages, that declared the slot. A record panel shows only when the user may see
// the record (lead / deal through the CRM scope, case through support's scope); the settings
// section only for a tenant-wide `iam.role.manage` holder (who manages plugins); a nav entry only
// for a user who holds at least one of the plugin's approved permissions.
import { grantsOf, type Access } from '@lavin/authz';
import { recordIdOf, type CrmRepository } from '@lavin/crm-adapter';
import type { Pool } from 'pg';
import { findCase } from '../support/index.ts';
import type { ContextKeys } from './context-token.ts';
import { RECORD_SLOTS, type Slot } from './ui-schema.ts';

export interface UiPlugin {
  id: string;
  name: string;
  origin: string;
  clientId: string;
  permissions: string[];
  slots: string[];
}

export async function uiPlugins(pool: Pool, tenantId: string): Promise<UiPlugin[]> {
  const { rows } = await pool.query<UiPlugin>(
    `SELECT p.id, p.manifest->>'name' AS name, p.ui_origin AS origin, t.client_id AS "clientId",
            t.permissions, ARRAY(SELECT jsonb_array_elements_text(p.manifest->'slots')) AS slots
       FROM conf.plugin p JOIN conf.plugin_tenant t ON t.plugin_id = p.id
      WHERE t.tenant_id = $1 AND t.enabled AND p.ui_origin IS NOT NULL
      ORDER BY p.id`,
    [tenantId],
  );
  return rows;
}

export const holdsAny = (access: Access, plugin: UiPlugin) =>
  plugin.permissions.some((key) => grantsOf(access, key) !== undefined);

export const managesPlugins = (access: Access) =>
  grantsOf(access, 'iam.role.manage')?.some((grant) => grant.length === 0) ?? false;

export interface RecordCheck {
  pool: Pool;
  crm: CrmRepository | null;
}

export async function mayViewRecord(
  check: RecordCheck,
  access: Access,
  record: { type: 'lead' | 'deal' | 'case'; id: string },
) {
  if (record.type === 'case') {
    const input = { id: record.id, permission: 'support.case.view' } as const;
    return (await findCase(check.pool, access, input)) !== undefined;
  }
  const recordId = recordIdOf(access.tenantId, record.type, record.id);
  if (!check.crm || !recordId) return false;
  return (await check.crm.get(access, record.type, recordId)) !== null;
}

export async function framesFor(
  keys: ContextKeys,
  input: { access: Access; userId: string; slot: Slot; recordId?: string; plugins: UiPlugin[] },
) {
  const type = RECORD_SLOTS[input.slot];
  const record = type && input.recordId ? { type, id: input.recordId } : null;
  return Promise.all(
    input.plugins.map(async (plugin) => {
      const { token, expiresAt } = await keys.mint({
        audience: plugin.clientId,
        userId: input.userId,
        tenantId: input.access.tenantId,
        slot: input.slot,
        record,
      });
      const src = `${plugin.origin}/slots/${input.slot}`;
      return {
        plugin_id: plugin.id,
        name: plugin.name,
        origin: plugin.origin,
        src,
        token,
        expires_at: expiresAt.toISOString(),
      };
    }),
  );
}
