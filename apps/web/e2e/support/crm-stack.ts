// Backend of the CRM browser test (T-539): real Corteza 2024.9.10 behind the CRM adapter on its
// least-privilege service account, the Core API with the CRM routes, two teams of one unit, and
// timeline rows (call, case, deal, task) for a contact made in the browser.
import { randomUUID } from 'node:crypto';
import { crmRoutes } from '@lavin/api';
import {
  advisoryLock,
  clientCredentialsToken,
  cortezaClient,
  cortezaCrm,
  ensureCrmSchema,
  provisionServiceAccount,
  recordIdOf,
  type CrmRepository,
} from '@lavin/crm-adapter';
import { startCorteza, type CortezaStack } from '@lavin/test-kit';
import type pg from 'pg';
import { startApi, type Audit, type Modules } from './api-stack.ts';

async function crmRepository(corteza: CortezaStack, pool: pg.Pool) {
  const baseUrl = corteza.baseUrl;
  const admin = cortezaClient({ baseUrl, token: () => corteza.token });
  await ensureCrmSchema(admin);
  const { clientId, secret } = await provisionServiceAccount(admin, 'lavin_crm');
  const token = clientCredentialsToken({ baseUrl, clientId, secret: async () => secret });
  const client = cortezaClient({ baseUrl, token });
  const crm = cortezaCrm(client, { namespace: 'lavin_crm', lock: advisoryLock(pool) });
  return { client, crm };
}

type Extra = (deps: { pool: pg.Pool; audit: Audit; crm: CrmRepository }) => Modules;

/** `repository` also feeds the deal projection (`startProjector`) when a test reads the board;
 * `extra` mounts more modules on the same API (e.g. the sales documents). */
export async function startCrmApi(pool: pg.Pool, keycloakUrl: string, extra: Extra = () => []) {
  const corteza = await startCorteza();
  const repository = await crmRepository(corteza, pool);
  const api = await startApi(pool, keycloakUrl, (audit) => [
    crmRoutes({ pool, audit, crm: repository.crm }),
    ...extra({ pool, audit, crm: repository.crm }),
  ]);
  return { corteza, api, repository };
}

export interface Organization {
  tenant: string;
  unit: string;
  teamA: string;
  teamB: string;
}

export async function seedOrganization(pool: pg.Pool, tenant: string): Promise<Organization> {
  const [unit, teamA, teamB] = [randomUUID(), randomUUID(), randomUUID()];
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'فروش')", [
    tenant,
    unit,
  ]);
  await pool.query(
    `INSERT INTO orgs.team (tenant_id, id, business_unit_id, name)
     VALUES ($1, $2, $4, 'تیم الف'), ($1, $3, $4, 'تیم ب')`,
    [tenant, teamA, teamB, unit],
  );
  return { tenant, unit, teamA, teamB };
}

/** A profile for a realm user, a member of `team`, bound to a template role; returns its id. */
export async function addPerson(
  pool: pg.Pool,
  org: Organization,
  person: { subject: string; username: string; role: string; team: string },
) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source, business_unit_id)
     VALUES ($1, $2, $3, $3, 'local', $4) RETURNING id`,
    [org.tenant, person.subject, person.username, org.unit],
  );
  const id = rows[0]?.id ?? '';
  await pool.query('INSERT INTO orgs.team_member (team_id, user_id) VALUES ($1, $2)', [
    person.team,
    id,
  ]);
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = $3`,
    [org.tenant, id, person.role],
  );
  return id;
}

async function seedCall(pool: pg.Pool, tenant: string, contactRef: string, agentId: string) {
  const identity = await pool.query<{ id: string }>(
    `INSERT INTO cust.identity
       (tenant_id, crm_contact_id, identity_type, identity_value, confidence, verification, linked_by)
     VALUES ($1, $2, 'email', 'ali@example.com', 1, 'agent_confirmed', 'test') RETURNING id`,
    [tenant, contactRef],
  );
  const connection = await pool.query<{ id: string }>(
    `INSERT INTO call.pbx_connection (tenant_id, name, host, port)
     VALUES ($1, 'PBX', 'pbx.internal', 5039) RETURNING id`,
    [tenant],
  );
  await pool.query(
    `INSERT INTO call.call
       (tenant_id, connection_id, linkedid, direction, agent_user_id, started_at, identity_id)
     VALUES ($1, $2, 'call-e2e', 'inbound', $3, '2026-12-01T11:00:00Z', $4)`,
    [tenant, connection.rows[0]?.id, agentId, identity.rows[0]?.id],
  );
}

async function seedTask(pool: pg.Pool, org: Organization, contactId: string) {
  const board = await pool.query<{ id: string }>(
    `INSERT INTO task.board (tenant_id, key, name, owner_team)
     VALUES ($1, 'crm-e2e', 'فروش', $2) RETURNING id`,
    [org.tenant, org.teamA],
  );
  const column = await pool.query<{ id: string }>(
    `INSERT INTO task.board_column (board_id, key, name, position)
     VALUES ($1, 'todo', 'انجام نشده', 1) RETURNING id`,
    [board.rows[0]?.id],
  );
  await pool.query(
    `INSERT INTO task.task
       (tenant_id, board_id, column_id, kind, title, team_id, related_type, related_id, created_at)
     VALUES ($1, $2, $3, 'standalone', 'پیگیری پیش‌فاکتور', $4, 'contact', $5, '2026-12-01T09:00:00Z')`,
    [org.tenant, board.rows[0]?.id, column.rows[0]?.id, org.teamA, contactId],
  );
}

/** A call, a case, a deal and a task of team A about the contact (Lavin id `contactId`). */
export async function seedTimeline(
  pool: pg.Pool,
  org: Organization,
  contact: { id: string; agentId: string },
) {
  const contactRef = recordIdOf(org.tenant, 'contact', contact.id);
  if (!contactRef) throw new Error('not a contact id of this tenant');
  await seedCall(pool, org.tenant, contactRef, contact.agentId);
  await pool.query(
    `INSERT INTO care.ticket (tenant_id, crm_contact_id, title, source, team_id, created_at)
     VALUES ($1, $2, 'خرابی دستگاه', 'manual', $3, '2026-12-01T10:00:00Z')`,
    [org.tenant, contactRef, org.teamA],
  );
  await pool.query(
    `INSERT INTO sale.crm_record
       (tenant_id, entity, record_id, revision, team_id, owner_user_id, fields, changed_at)
     VALUES ($1, 'deal', 'deal-e2e', 1, $2, $3, $4, '2026-12-01T08:00:00Z')`,
    [org.tenant, org.teamA, contact.agentId, { title: 'قرارداد سالانه', contact_id: contactRef }],
  );
  await seedTask(pool, org, contact.id);
}
