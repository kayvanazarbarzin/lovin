// Create a local account (T-347): only a tenant-wide `iam.user.create` grant sees the form; the API
// checks again. AD users are created in AD.
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { NewUserForm } from '../../../../../features/users/NewUserForm.tsx';
import { getT } from '../../../../../lib/locale.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { allows } from '../../../../../lib/navigation.ts';
import { requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function NewUserPage() {
  const t = await getT();
  await requireSession('/admin/users/new');
  const me = await loadMe();
  if (!allows(me?.permissions ?? {}, 'iam.user.create', 'tenant'))
    return <Forbidden title="users.new.title" />;
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <a href="/admin/users" className="text-sm text-brand-700 underline">
          {t('users.back')}
        </a>
        <h1 className="text-xl font-semibold">{t('users.new.title')}</h1>
        <p className="text-sm text-muted">{t('users.new.intro')}</p>
      </header>
      <NewUserForm />
    </main>
  );
}
