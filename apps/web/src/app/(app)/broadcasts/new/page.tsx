// A new broadcast (T-614) for `channels.message.send`. The sending accounts come with the list
// route, because most senders may not open the account list; segments show only to who may see them.
import { loadBroadcasts, loadSegments } from '../../../../features/broadcasts/broadcast-load.ts';
import { SEND } from '../../../../features/broadcasts/broadcast-model.ts';
import { BroadcastForm } from '../../../../features/broadcasts/BroadcastForm.tsx';
import { recordOptions } from '../../../../features/crm/load.ts';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { getT } from '../../../../lib/locale.ts';
import { loadMe } from '../../../../lib/me.ts';
import { allows } from '../../../../lib/navigation.ts';
import { requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function NewBroadcastPage() {
  const t = await getT();
  const session = await requireSession('/broadcasts/new');
  const permissions = (await loadMe())?.permissions ?? {};
  if (!allows(permissions, SEND)) return <Forbidden title="broadcast.new" />;
  const [page, segments, contacts] = await Promise.all([
    loadBroadcasts(session, { limit: 1 }),
    loadSegments(session, permissions),
    allows(permissions, 'crm.contact.view') ? recordOptions(session, 'contacts') : [],
  ]);
  const accounts = page?.accounts ?? [];
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <a href="/broadcasts" className="text-sm text-brand-700 underline">
          {t('broadcast.back')}
        </a>
        <h1>{t('broadcast.new')}</h1>
        <p className="text-sm">{t('broadcast.intro')}</p>
      </header>
      {accounts.length ? (
        <BroadcastForm
          accounts={accounts}
          segments={segments.length ? segments : null}
          contacts={contacts}
        />
      ) : (
        <p role="status">{t('broadcast.account.missing')}</p>
      )}
    </main>
  );
}
