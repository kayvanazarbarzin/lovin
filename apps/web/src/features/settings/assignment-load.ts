// Choices of the assignment-rules editor (T-538), read server-side: the tenant's teams with their
// members (`iam.user.read`) and customer groups (`crm.group.view`). Without the teams the setting
// keeps the JSON field; without the groups their keys are typed.
import type { Session } from '../../lib/auth/store.ts';
import { apiFetch } from '../../lib/session.ts';
import { loadGroups } from '../crm/group-load.ts';
import type { Member, OrganizationView } from '../organization/model.ts';
import type { AssignmentChoices } from './value.ts';

export const ASSIGNMENT_KEY = 'crm.assignment_rules';

async function teamMembers(session: Session, teamId: string) {
  const response = await apiFetch(session, `/admin/organization/teams/${teamId}/members`);
  if (!response.ok) return [];
  const { members } = (await response.json()) as { members: Member[] };
  return members.map((member) => ({
    id: member.user_id,
    name: member.display_name || member.username,
  }));
}

export async function assignmentChoices(
  session: Session,
  canListGroups: boolean,
): Promise<AssignmentChoices | undefined> {
  const [structure, groups] = await Promise.all([
    apiFetch(session, '/admin/organization'),
    canListGroups ? loadGroups(session) : null,
  ]);
  if (!structure.ok) return undefined;
  const { teams } = (await structure.json()) as OrganizationView;
  const members = await Promise.all(teams.map((team) => teamMembers(session, team.id)));
  return {
    groups: groups?.map((group) => ({ value: group.key, label: group.name })) ?? null,
    teams: teams.map((team, index) => ({
      id: team.id,
      name: team.name,
      members: members[index] ?? [],
    })),
  };
}
