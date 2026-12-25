// One user's roles (T-346) and account (T-347): the API answers only a tenant-wide
// `iam.role.manage` grant; a user of another tenant is not found.
import type { MessageKey, Translate } from '@lavin/i18n';
import { Bidi } from '@lavin/ui';
import { notFound } from 'next/navigation';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { AccountActions } from '../../../../../features/users/AccountActions.tsx';
import type { RolesView, UserSummary } from '../../../../../features/users/model.ts';
import { RoleEditor } from '../../../../../features/users/RoleEditor.tsx';
import { UUID } from '../../../../../lib/api-call.ts';
import { getT } from '../../../../../lib/locale.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { allows } from '../../../../../lib/navigation.ts';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';
import { userNames } from '../actions.ts';

export const dynamic = 'force-dynamic';

const CREATED: Record<string, MessageKey> = {
  set: 'users.created.set',
  emailed: 'users.created.emailed',
  email_failed: 'users.created.email_failed',
};

/** Which account buttons the caller's tenant-wide grants show (the API checks each call). */
async function accountGrants() {
  const permissions = (await loadMe())?.permissions ?? {};
  return {
    update: allows(permissions, 'iam.user.update', 'tenant'),
    disable: allows(permissions, 'iam.user.disable', 'tenant'),
    revoke: allows(permissions, 'iam.session.revoke', 'tenant'),
    audit: allows(permissions, 'admin.audit.read'),
  };
}

function UserHeader(props: { user: UserSummary; canAudit: boolean; t: Translate }) {
  const { user, t } = props;
  return (
    <header className="flex flex-col gap-1">
      <a href="/admin/users" className="text-sm text-brand-700 underline">
        {t('users.back')}
      </a>
      <h1>
        <bdi>{user.display_name}</bdi>
      </h1>
      <p className="text-sm text-muted">
        <Bidi dir="ltr">{user.username}</Bidi>
      </p>
      <p className="text-sm text-muted">{t('users.rolesHint')}</p>
      {props.canAudit ? (
        <a href={`/admin/audit?actor=${user.id}`} className="text-sm text-brand-700 underline">
          {t('audit.ofUser')}
        </a>
      ) : null}
    </header>
  );
}

export default async function UserRolesPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string | string[] }>;
}) {
  const t = await getT();
  const { id } = await props.params;
  const { created } = await props.searchParams;
  if (!UUID.test(id)) notFound();
  const session = await requireSession(`/admin/users/${id}`);
  const response = await apiFetch(session, `/admin/users/${id}/roles`);
  if (response.status === 404) notFound();
  if (response.status === 403) return <Forbidden title="users.title" />;
  if (!response.ok) throw new Error(`user roles: ${response.status}`);
  const view = (await response.json()) as RolesView;
  const requesterId = view.pending?.requested_by;
  const [names, can] = await Promise.all([
    requesterId ? userNames([requesterId]) : ({} as Record<string, string>),
    accountGrants(),
  ]);
  const createdMessage = typeof created === 'string' ? CREATED[created] : undefined;
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <UserHeader user={view.user} canAudit={can.audit} t={t} />
      {createdMessage ? (
        <p role="status" className="text-success-600">
          {t(createdMessage)}
        </p>
      ) : null}
      {can.update || can.disable || can.revoke ? (
        <AccountActions user={view.user} can={can} />
      ) : null}
      <RoleEditor
        view={view}
        requester={(requesterId && names[requesterId]) || requesterId || ''}
      />
    </main>
  );
}
