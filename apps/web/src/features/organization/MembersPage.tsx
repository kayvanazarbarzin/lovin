// One unit's or team's page (T-348): its name (renamed with `admin.settings.change`) and members
// (changed with `iam.user.update`). The API answers only a tenant-wide `iam.user.read`; another
// tenant's id is not found.
import { notFound } from 'next/navigation';
import { UUID } from '../../lib/api-call.ts';
import { getT } from '../../lib/locale.ts';
import { loadMe } from '../../lib/me.ts';
import { allows } from '../../lib/navigation.ts';
import { apiFetch, requireSession } from '../../lib/session.ts';
import { Forbidden } from '../shell/Forbidden.tsx';
import { MemberEditor } from './MemberEditor.tsx';
import type { Member, MemberKind, OrganizationView } from './model.ts';
import { RenameNode } from './StructureForms.tsx';

const API_PATH: Record<MemberKind, string> = { unit: 'business-units', team: 'teams' };
const PAGE_PATH: Record<MemberKind, string> = { unit: 'units', team: 'teams' };

/** The node's name and members, null when refused, or not-found. */
async function load(kind: MemberKind, id: string) {
  const session = await requireSession(`/admin/organization/${PAGE_PATH[kind]}/${id}`);
  const [structure, members] = await Promise.all([
    apiFetch(session, '/admin/organization'),
    apiFetch(session, `/admin/organization/${API_PATH[kind]}/${id}/members`),
  ]);
  if (members.status === 404) notFound();
  if (structure.status === 403 || members.status === 403) return null;
  if (!structure.ok || !members.ok) throw new Error(`organization members: ${members.status}`);
  const view = (await structure.json()) as OrganizationView;
  const nodes = kind === 'team' ? view.teams : view.business_units;
  const name = nodes.find((node) => node.id === id)?.name;
  if (name === undefined) notFound();
  return { name, members: ((await members.json()) as { members: Member[] }).members };
}

export async function MembersPage({ kind, id }: { kind: MemberKind; id: string }) {
  const t = await getT();
  if (!UUID.test(id)) notFound();
  const [loaded, me] = await Promise.all([load(kind, id), loadMe()]);
  if (!loaded) return <Forbidden title="organization.title" />;
  const permissions = me?.permissions ?? {};
  const title = kind === 'team' ? 'organization.teamMembers' : 'organization.unitMembers';
  const caption = t(title, { name: loaded.name });
  const hint = kind === 'team' ? 'organization.teamMembersHint' : 'organization.unitMembersHint';
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <a href="/admin/organization" className="text-sm text-brand-700 underline">
          {t('organization.back')}
        </a>
        <h1 className="text-xl font-semibold">{caption}</h1>
        <p className="text-sm text-muted">{t(hint)}</p>
      </header>
      {allows(permissions, 'admin.settings.change', 'tenant') ? (
        <RenameNode kind={kind} id={id} name={loaded.name} />
      ) : null}
      <MemberEditor
        kind={kind}
        id={id}
        members={loaded.members}
        caption={caption}
        canEdit={allows(permissions, 'iam.user.update', 'tenant')}
      />
    </main>
  );
}
