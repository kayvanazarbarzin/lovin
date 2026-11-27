import { randomUUID } from 'node:crypto';
import { AUTHZ_CHANGED_EVENT, bindBootstrapAdmin, type Authorizer } from '@lavin/authz';
import { createEvent, writeOutbox } from '@lavin/events';
import type { Pool, PoolClient } from 'pg';
import type { Principal } from '../../auth.ts';
import { transaction } from '../../db.ts';
import { writeAudit } from '../audit/index.ts';
import { installedSubject, pinBreakGlass, saveIdentity, type Identity } from './repo.ts';

interface Change {
  action: 'org.profile.sync' | 'iam.role.bootstrap';
  id: string;
  version: number;
  correlationId: string;
  actor: { type: 'user' | 'system'; id: string };
  roleId?: string;
}

async function recordChange(tx: PoolClient, tenantId: string, change: Change) {
  const changes = change.roleId
    ? { role_id: change.roleId, scope_type: 'tenant' }
    : { version: change.version };
  await writeAudit(tx, {
    tenant_id: tenantId,
    actor_type: change.actor.type,
    actor_id: change.actor.id,
    action: change.action,
    entity_type: 'user_profile',
    entity_id: change.id,
    changes,
    correlation_id: change.correlationId,
    outcome: 'success',
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: tenantId,
      event_type: AUTHZ_CHANGED_EVENT,
      schema_version: 1,
      aggregate_type: 'user_profile',
      aggregate_id: change.id,
      aggregate_version: change.version,
      correlation_id: change.correlationId,
      actor: change.actor,
      payload: {},
    }),
  );
}

export async function syncIdentity(pool: Pool, identity: Identity, correlationId: string) {
  return transaction(pool, async (tx) => {
    const row = await saveIdentity(tx, identity);
    if (!row?.changed) return false;
    const actor = identity.last_login_at
      ? { type: 'user' as const, id: row.id }
      : { type: 'system' as const, id: 'org-sync' };
    await recordChange(tx, identity.tenant_id, {
      ...row,
      action: 'org.profile.sync',
      correlationId,
      actor,
    });
    return true;
  });
}

export function loginAuthorizer(pool: Pool, authorizer: Authorizer) {
  return {
    access: (principal: Principal, correlationId: string) =>
      authorizer.access(principal, async () => {
        if (principal.kind === 'service') return;
        await syncIdentity(
          pool,
          {
            tenant_id: principal.tenantId,
            keycloak_sub: principal.subject,
            username: principal.username ?? principal.subject,
            display_name: principal.displayName ?? principal.username ?? principal.subject,
            email: principal.email ?? null,
            locale: principal.locale ?? null,
            source: principal.federationId ? 'ad' : 'local',
            directory_groups: [...principal.groups, ...(principal.groupDns ?? [])],
            directory_active: true,
            identity_observed_at: new Date(principal.issuedAt * 1000),
            last_login_at: new Date((principal.loginAt ?? principal.issuedAt) * 1000),
          },
          correlationId,
        );
      }),
  };
}

export async function installIdentity(pool: Pool, identity: Identity) {
  if (
    identity.source !== 'local' ||
    identity.username !== 'breakglass' ||
    !identity.directory_active
  ) {
    throw new Error('installation requires the enabled local break-glass account');
  }
  return transaction(pool, async (tx) => {
    const tenantId = identity.tenant_id;
    const installed = await installedSubject(tx, tenantId);
    if (installed === identity.keycloak_sub) return false;
    if (installed !== null)
      throw new Error('break-glass subject differs from the installed identity');
    await saveIdentity(tx, identity);
    const user = await pinBreakGlass(tx, tenantId, identity.keycloak_sub);
    await recordChange(tx, tenantId, {
      ...user,
      roleId: await bindBootstrapAdmin(tx, tenantId, user.id),
      correlationId: randomUUID(),
      action: 'iam.role.bootstrap',
      actor: { type: 'system', id: 'org-install' },
    });
    return true;
  });
}
