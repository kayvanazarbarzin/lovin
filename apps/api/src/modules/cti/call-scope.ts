// The scope of a recorded call is its agent's (permission matrix; T-218 recordings, T-522
// transcripts): `own`/`assigned` = the caller took the call, `team` = the agent is in a granted
// team, `business_unit` = the agent's unit. A call without an agent is reached only through a
// tenant-wide grant. An agent in several teams gives one row per team, so lists use DISTINCT.
import { scopeFilter, type Access } from '@lavin/authz';

/** Joins after `call.call c`: the agent's profile and team memberships. */
export const CALL_AGENT_JOINS = `LEFT JOIN orgs.user_profile agent ON agent.id = c.agent_user_id
  LEFT JOIN orgs.team_member agent_team ON agent_team.user_id = c.agent_user_id`;

export const callScope = (access: Access, permission: string, firstParameter: number) =>
  scopeFilter(access, permission, {
    columns: {
      tenant: 'c.tenant_id',
      team: 'agent_team.team_id',
      businessUnit: 'agent.business_unit_id',
      assignee: 'c.agent_user_id',
      owner: 'c.agent_user_id',
    },
    firstParameter,
  });
