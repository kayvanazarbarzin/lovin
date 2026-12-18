// The voice bot's service principal (T-559, T-560, owner 2026-12-18): role `service.voice-bot` with
// `cti.call.transfer` and its data tools' permissions (match the caller to a contact, read the
// caller's cases, open a case, open a callback task), all at tenant scope, bound to Keycloak client
// `lavin-voice-bot`; the tools keep reads to the matched caller. `pnpm org:install` grants it; running it again
// replaces the role's permissions and the binding with the same ones. Audited as a system change,
// with an authz-changed event so cached access is dropped.
import { randomUUID } from 'node:crypto';
import { AUTHZ_CHANGED_EVENT } from '@lavin/authz';
import { createEvent, writeOutbox } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';
import { setServiceGrant } from '../iam/index.ts';
import { CASE_CREATE, CASE_VIEW, CONTACT_VIEW, TASK_CREATE } from './bot-tools.ts';
import { TRANSFER, VOICE_BOT_CLIENT } from './handoff.ts';

const ACTOR = 'org-install';

export async function grantVoiceBot(tx: ClientBase, tenantId: string) {
  const permissions = [TRANSFER, CONTACT_VIEW, CASE_VIEW, CASE_CREATE, TASK_CREATE];
  const roleId = await setServiceGrant(tx, {
    tenantId,
    clientId: VOICE_BOT_CLIENT,
    name: 'voice-bot',
    displayName: 'ربات صوتی',
    permissions,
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
    changes: { client_id: VOICE_BOT_CLIENT, permissions },
    outcome: 'success',
    correlation_id: correlationId,
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: tenantId,
      event_type: AUTHZ_CHANGED_EVENT,
      schema_version: 1,
      aggregate_type: 'role',
      aggregate_id: roleId,
      aggregate_version: 1,
      correlation_id: correlationId,
      actor: { type: 'system', id: ACTOR },
      payload: {},
    }),
  );
  return roleId;
}
