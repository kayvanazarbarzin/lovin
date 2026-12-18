// T-566: contacts and accounts created before Lavin stored their business unit carry a team but no
// `bu_id`, so business-unit grants (`B`, matched on `bu_id`) never reached them. A run gives every
// live record of a team without a unit that team's unit (teams never change unit, so the team's
// unit is the record's, as deals already get at creation). A written record no longer matches the
// query, so the first page is read again until it comes back short; `MAX_PAGES` bounds a run when
// a record cannot be written. A record edited at the same moment is skipped; the next run retries.
import { CrmConflictError } from './lock.ts';
import type { ProjectionTarget } from './projector.ts';
import type { CrmEntity } from './repository.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE = 100;
const MAX_PAGES = 20;

interface Team {
  id: string;
  business_unit_id: string;
}

async function teamsOf(target: ProjectionTarget) {
  const { rows } = await target.pool.query<Team>(
    'SELECT id, business_unit_id FROM orgs.team WHERE tenant_id = $1',
    [target.tenantId],
  );
  return rows.filter((team) => UUID.test(team.id) && UUID.test(team.business_unit_id));
}

async function assignTeam(target: ProjectionTarget, entity: CrmEntity, team: Team) {
  const { ns, module } = await target.crm.meta(entity);
  const query = `tenant_id = '${target.tenantId}' AND team_id = '${team.id}' AND bu_id IS NULL`;
  const unit = { teamId: team.id, businessUnitId: team.business_unit_id };
  let assigned = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { set } = await target.client.search(ns, module.moduleID, {
      query,
      limit: String(PAGE),
    });
    let written = 0;
    for (const { recordID } of set) {
      const record = { entity, id: recordID, tenantId: target.tenantId };
      const saved = await target.crm.assignUnit(record, unit).catch((error: unknown) => {
        if (error instanceof CrmConflictError) return false;
        throw error;
      });
      if (saved) written += 1;
    }
    assigned += written;
    if (set.length < PAGE || written === 0) break;
  }
  return assigned;
}

/** Gives the entity's records that have a team but no business unit their team's unit; returns how many. */
export async function assignUnits(target: ProjectionTarget, entity: CrmEntity) {
  if (!UUID.test(target.tenantId)) throw new Error('tenant id is not a UUID');
  let assigned = 0;
  for (const team of await teamsOf(target)) assigned += await assignTeam(target, entity, team);
  return assigned;
}
