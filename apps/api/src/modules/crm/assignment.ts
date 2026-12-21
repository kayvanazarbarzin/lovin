// Customer-group assignment (T-538, owner 2026-12-12): when a lead or deal is created for an
// account, the first rule of the active `crm.assignment_rules` whose group holds the account
// decides its team, and its owner when the rule names one (else it waits in the team's queue).
// The record is then created under a grant limited to that team: the rule, approved by a second
// admin, decides where it goes, not the creator's scope. A later reassignment by someone with the
// assign grant wins. The rule's owner must be able to read what they get (T-587): the setting test
// refuses one who cannot read that team's leads and deals, and one who lost that right since (or
// was disabled) is left out, so the record waits in the team's queue.
import type { Access } from '@lavin/authz';
import { recordIdOf, type CrmRepository } from '@lavin/crm-adapter';
import {
  activeVersion,
  ASSIGNMENT_RULES_KEY,
  assignmentRulesSchema,
  type AssignmentRule,
} from '@lavin/settings';
import type { Pool } from 'pg';
import { groupsOf } from './group-accounts.ts';
import { missingGroups } from './group-lookup.ts';
import { profileMayOwn, type Seat } from './owner-check.ts';

export interface Placement {
  group: string;
  teamId: string;
  ownerUserId: string;
  businessUnitId: string | null;
}

async function activeRules(pool: Pool, tenantId: string) {
  const key = { tenant: tenantId, key: ASSIGNMENT_RULES_KEY, environment: 'prod' as const };
  const parsed = assignmentRulesSchema.safeParse((await activeVersion(pool, key))?.value);
  return parsed.success ? parsed.data.rules : [];
}

/** The rule team's seat; null when the team is gone. */
async function teamSeat(pool: Pool, tenantId: string, teamId: string): Promise<Seat | null> {
  const { rows } = await pool.query<{ business_unit_id: string | null }>(
    'SELECT business_unit_id FROM orgs.team WHERE tenant_id = $1 AND id = $2',
    [tenantId, teamId],
  );
  return rows[0] ? { tenantId, teamId, businessUnitId: rows[0].business_unit_id } : null;
}

/** Where a new record for the account goes by the rules; null when no rule takes it. */
export async function placementFor(
  pool: Pool,
  tenantId: string,
  accountId: string,
  entity: 'lead' | 'deal',
): Promise<Placement | null> {
  const rules = await activeRules(pool, tenantId);
  if (!rules.length) return null;
  const groups = new Set(await groupsOf(pool, tenantId, accountId));
  const rule = rules.find((item) => groups.has(item.group));
  const seat = rule ? await teamSeat(pool, tenantId, rule.team_id) : null;
  if (!rule || !seat) return null;
  const owner = rule.owner_user_id ?? '';
  const keeps = owner !== '' && (await profileMayOwn(pool, `crm.${entity}.view`, seat, owner));
  return {
    group: rule.group,
    teamId: rule.team_id,
    ownerUserId: keeps ? owner : '',
    businessUnitId: seat.businessUnitId,
  };
}

/** A linked account must be one the caller can read (else 422, without telling whether it exists). */
export async function accountVisible(crm: CrmRepository, access: Access, accountId: string) {
  const recordId = recordIdOf(access.tenantId, 'account', accountId);
  return Boolean(recordId && (await crm.get(access, 'account', recordId)));
}

/** A grant to create one kind of record in the placement's team and nothing else. */
export function placementAccess(
  tenantId: string,
  entity: 'lead' | 'deal',
  placement: Placement,
): Access {
  return {
    tenantId,
    userId: null,
    teamIds: [placement.teamId],
    grants: { [`crm.${entity}.create`]: [[{ scope: 'team', ids: [placement.teamId] }]] },
    redactions: {},
  };
}

/** The setting's test hook: every group is live, every team exists, every owner is in its team. */
export function assignmentRulesTest(pool: Pool) {
  return async (input: { value: unknown; tenantId: string }) => {
    const parsed = assignmentRulesSchema.safeParse(input.value);
    if (!parsed.success) return { ok: false as const, reason: 'invalid_value' };
    const { rules } = parsed.data;
    const unknown = await missingGroups(pool, input.tenantId, [
      ...new Set(rules.map((rule) => rule.group)),
    ]);
    if (unknown.length) return { ok: false as const, reason: `unknown_group:${unknown[0]}` };
    const { rows } = await pool.query<{ teams: number; owners: number }>(
      `SELECT count(*) FILTER (WHERE t.id IS NULL)::int AS teams,
              count(*) FILTER (WHERE r.owner_user_id IS NOT NULL AND m.user_id IS NULL)::int AS owners
         FROM jsonb_to_recordset($2::jsonb) AS r(team_id uuid, owner_user_id uuid)
         LEFT JOIN orgs.team t ON t.tenant_id = $1 AND t.id = r.team_id
         LEFT JOIN orgs.team_member m ON m.team_id = t.id AND m.user_id = r.owner_user_id`,
      [input.tenantId, JSON.stringify(rules)],
    );
    if (rows[0]?.teams) return { ok: false as const, reason: 'unknown_team' };
    if (rows[0]?.owners) return { ok: false as const, reason: 'owner_not_in_team' };
    if (await ownerCannotRead(pool, input.tenantId, rules))
      return { ok: false as const, reason: 'owner_cannot_read' };
    return { ok: true as const };
  };
}

/** Whether some rule's owner could not read a lead or deal the rule puts in its team. */
async function ownerCannotRead(pool: Pool, tenantId: string, rules: AssignmentRule[]) {
  for (const rule of rules) {
    const seat = rule.owner_user_id ? await teamSeat(pool, tenantId, rule.team_id) : null;
    if (!rule.owner_user_id || !seat) continue;
    for (const permission of ['crm.lead.view', 'crm.deal.view'])
      if (!(await profileMayOwn(pool, permission, seat, rule.owner_user_id))) return true;
  }
  return false;
}
