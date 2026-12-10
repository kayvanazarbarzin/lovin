// Business units, teams and who belongs to them (T-348). A unit's parent is set once, at creation,
// so the tree cannot loop. A profile's home unit (`orgs.user_profile.business_unit_id`) and its
// team memberships are the org context of scope filters: each change bumps cached access.
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../../db.ts';
import { namedWrite, recordChange, refused, type Caller, type Refusal } from './record.ts';

async function exists(
  tx: PoolClient,
  table: 'business_unit' | 'team',
  tenantId: string,
  id: string,
) {
  const { rowCount } = await tx.query(
    `SELECT 1 FROM orgs.${table} WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
    [tenantId, id],
  );
  return rowCount === 1;
}

async function profileExists(tx: PoolClient, tenantId: string, userId: string) {
  const { rowCount } = await tx.query(
    `SELECT 1 FROM orgs.user_profile WHERE tenant_id = $1 AND id = $2 AND source <> 'service'`,
    [tenantId, userId],
  );
  return rowCount === 1;
}

export function createUnit(
  pool: Pool,
  caller: Caller,
  input: { name: string; parent_id: string | null },
) {
  return namedWrite(() =>
    transaction(pool, async (tx) => {
      if (input.parent_id && !(await exists(tx, 'business_unit', caller.tenantId, input.parent_id)))
        return refused(404, 'UNIT_NOT_FOUND');
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO orgs.business_unit (tenant_id, parent_id, name) VALUES ($1, $2, $3) RETURNING id`,
        [caller.tenantId, input.parent_id, input.name],
      );
      const id = rows[0]?.id ?? '';
      const entity = { type: 'business_unit', id } as const;
      await recordChange(tx, caller, {
        action: 'org.unit.create',
        entity,
        changes: { name: input.name, parent_id: input.parent_id },
      });
      return { id };
    }),
  );
}

export function createTeam(
  pool: Pool,
  caller: Caller,
  input: { business_unit_id: string; name: string },
) {
  return namedWrite(() =>
    transaction(pool, async (tx) => {
      if (!(await exists(tx, 'business_unit', caller.tenantId, input.business_unit_id)))
        return refused(404, 'UNIT_NOT_FOUND');
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id`,
        [caller.tenantId, input.business_unit_id, input.name],
      );
      const id = rows[0]?.id ?? '';
      await recordChange(tx, caller, {
        action: 'org.team.create',
        entity: { type: 'team', id },
        changes: { name: input.name, business_unit_id: input.business_unit_id },
      });
      return { id };
    }),
  );
}

export function rename(
  pool: Pool,
  caller: Caller,
  input: { table: 'business_unit' | 'team'; id: string; name: string },
) {
  const kind = input.table === 'team' ? 'team' : 'unit';
  return namedWrite(() =>
    transaction(pool, async (tx) => {
      const { rowCount } = await tx.query(
        `UPDATE orgs.${input.table} SET name = $3 WHERE tenant_id = $1 AND id = $2`,
        [caller.tenantId, input.id, input.name],
      );
      if (rowCount !== 1)
        return refused(404, kind === 'team' ? 'TEAM_NOT_FOUND' : 'UNIT_NOT_FOUND');
      await recordChange(tx, caller, {
        action: `org.${kind}.rename`,
        entity: { type: input.table, id: input.id },
        changes: { name: input.name },
      });
      return { id: input.id };
    }),
  );
}

interface Membership {
  teamId: string;
  userId: string;
  isLead: boolean;
}

/** Adds the profile to the team, or changes whether it leads it; nothing changes → no event. */
export function setTeamMember(pool: Pool, caller: Caller, input: Membership) {
  return transaction(pool, async (tx): Promise<Refusal | null> => {
    if (!(await exists(tx, 'team', caller.tenantId, input.teamId)))
      return refused(404, 'TEAM_NOT_FOUND');
    if (!(await profileExists(tx, caller.tenantId, input.userId)))
      return refused(404, 'USER_NOT_FOUND');
    const { rows } = await tx.query<{ added: boolean }>(
      `INSERT INTO orgs.team_member (team_id, user_id, is_lead) VALUES ($1, $2, $3)
       ON CONFLICT (team_id, user_id) DO UPDATE SET is_lead = EXCLUDED.is_lead
         WHERE team_member.is_lead IS DISTINCT FROM EXCLUDED.is_lead
       RETURNING (xmax = 0) AS added`,
      [input.teamId, input.userId, input.isLead],
    );
    const row = rows[0];
    if (!row) return null;
    await recordChange(tx, caller, {
      action: row.added ? 'org.team.member_add' : 'org.team.member_update',
      entity: { type: 'user_profile', id: input.userId },
      changes: { team_id: input.teamId, is_lead: input.isLead },
    });
    return null;
  });
}

export function removeTeamMember(pool: Pool, caller: Caller, input: Omit<Membership, 'isLead'>) {
  return transaction(pool, async (tx): Promise<Refusal | null> => {
    if (!(await exists(tx, 'team', caller.tenantId, input.teamId)))
      return refused(404, 'TEAM_NOT_FOUND');
    const { rowCount } = await tx.query(
      'DELETE FROM orgs.team_member WHERE team_id = $1 AND user_id = $2',
      [input.teamId, input.userId],
    );
    if (rowCount !== 1) return null;
    await recordChange(tx, caller, {
      action: 'org.team.member_remove',
      entity: { type: 'user_profile', id: input.userId },
      changes: { team_id: input.teamId },
    });
    return null;
  });
}

/** Sets (`member`) or clears the profile's home unit; clearing another unit's member is a no-op. */
export function setHomeUnit(
  pool: Pool,
  caller: Caller,
  input: { unitId: string; userId: string; member: boolean },
) {
  return transaction(pool, async (tx): Promise<Refusal | null> => {
    if (!(await exists(tx, 'business_unit', caller.tenantId, input.unitId)))
      return refused(404, 'UNIT_NOT_FOUND');
    if (!(await profileExists(tx, caller.tenantId, input.userId)))
      return refused(404, 'USER_NOT_FOUND');
    const { rows } = await tx.query<{ version: number }>(
      `UPDATE orgs.user_profile SET business_unit_id = $4, version = version + 1
        WHERE tenant_id = $1 AND id = $2
          AND business_unit_id IS DISTINCT FROM $4
          AND ($5 OR business_unit_id = $3)
        RETURNING version`,
      [
        caller.tenantId,
        input.userId,
        input.unitId,
        input.member ? input.unitId : null,
        input.member,
      ],
    );
    const row = rows[0];
    if (!row) return null;
    await recordChange(tx, caller, {
      action: input.member ? 'org.unit.member_add' : 'org.unit.member_remove',
      entity: { type: 'user_profile', id: input.userId },
      version: row.version,
      changes: { business_unit_id: input.unitId },
    });
    return null;
  });
}
