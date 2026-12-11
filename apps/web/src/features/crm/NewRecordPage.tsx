// Creating an account or contact (T-539); a contact opened from an account starts linked to it.
// The link shows only with the create grant; the API checks the call again.
import { UUID } from '../../lib/api-call.ts';
import { getT } from '../../lib/locale.ts';
import { loadMe } from '../../lib/me.ts';
import { allows } from '../../lib/navigation.ts';
import { requireSession } from '../../lib/session.ts';
import { Forbidden } from '../shell/Forbidden.tsx';
import { accountOptions, loadChoices } from './load.ts';
import { ENTITY, type CrmKind } from './model.ts';
import { RecordForm } from './RecordForm.tsx';

export async function NewRecordPage({ kind, account }: { kind: CrmKind; account?: string }) {
  const t = await getT();
  const session = await requireSession(`/crm/${kind}/new`);
  const me = await loadMe();
  if (!allows(me?.permissions ?? {}, `crm.${ENTITY[kind]}.create`))
    return <Forbidden title={`crm.${kind}.create`} />;
  const accountId = account && UUID.test(account) ? account : undefined;
  const [accounts, choices] = await Promise.all([
    kind === 'contacts' ? accountOptions(session, accountId) : undefined,
    kind === 'accounts' ? loadChoices(session) : undefined,
  ]);
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <a href={`/crm/${kind}`} className="text-sm text-brand-700 underline">
          {t(`crm.${kind}.back`)}
        </a>
        <h1 className="text-xl font-semibold">{t(`crm.${kind}.new`)}</h1>
      </header>
      <RecordForm
        kind={kind}
        {...(accounts ? { accounts } : {})}
        {...(choices ? { choices } : {})}
        {...(accountId ? { accountId } : {})}
      />
    </main>
  );
}
