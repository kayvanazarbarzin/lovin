// Role of one of Lavin's own service accounts, granted by `pnpm org:install` (T-559 the voice bot,
// T-629 the worker): `service.<name>` with exactly the given permissions at tenant scope, bound to
// the Keycloak client. It takes the place of every other binding the client has in the tenant, so
// running it again changes nothing. Audited as a system change, with an authz-changed event so
// cached access is dropped.
import { randomUUID } from 'node:crypto';
import { AUTHZ_CHANGED_EVENT } from '@lavin/authz';
import { createEvent, writeOutbox } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';
import { setServiceGrant, type ServiceGrant } from './service-grants.ts';

const ACTOR = 'org-install';

export type InstalledService = Pick<
  ServiceGrant,
  'tenantId' | 'clientId' | 'name' | 'displayName' | 'permissions'
>;

export async function grantInstalledService(tx: ClientBase, service: InstalledService) {
  const { tenantId, clientId, permissions } = service;
  const roleId = await setServiceGrant(tx, {
    ...service,
    scope_type: 'tenant',
    scope_id: null,
    grantedBy: null,
  });
  const correlationId = randomUUID();
  await writeAudit(tx, {
    tenant_id: tenantId,
    actor_type: 'system',
    actor_id: ACTOR,
    action: 'iam.service_grant.set',
    entity_type: 'iam.role',
    entity_id: roleId,
    changes: { client_id: clientId, permissions },
    outcome: 'success',
    correlation_id: correlationId,
  });
  const changed = createEvent({
    tenant_id: tenantId,
    event_type: AUTHZ_CHANGED_EVENT,
    schema_version: 1,
    aggregate_type: 'role',
    aggregate_id: roleId,
    aggregate_version: 1,
    correlation_id: correlationId,
    actor: { type: 'system', id: ACTOR },
    payload: {},
  });
  await writeOutbox(tx, changed);
  return roleId;
}
