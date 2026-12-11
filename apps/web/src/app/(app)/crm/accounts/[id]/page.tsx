// One account (T-539): its fields, its contacts in the caller's scope (each opens its 360 view)
// and, with the edit grant, the edit form. Outside the caller's scope the API answers 404 and the
// page shows "forbidden" without telling whether the account exists.
import type { Locale, Translate } from '@lavin/i18n';
import { notFound } from 'next/navigation';
import { accountDisplay } from '../../../../../features/crm/account-model.ts';
import { loadChoices, loadPage, loadRecord } from '../../../../../features/crm/load.ts';
import type { CrmPage } from '../../../../../features/crm/model.ts';
import { RecordFields, RecordHeader } from '../../../../../features/crm/RecordDetail.tsx';
import { RecordForm } from '../../../../../features/crm/RecordForm.tsx';
import { RecordTable } from '../../../../../features/crm/RecordTable.tsx';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { UUID } from '../../../../../lib/api-call.ts';
import { getLocale, getT } from '../../../../../lib/locale.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { allows } from '../../../../../lib/navigation.ts';
import { requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

function AccountContacts(props: {
  id: string;
  page: CrmPage;
  canCreate: boolean;
  t: Translate;
  locale: Locale;
}) {
  const { id, t } = props;
  return (
    <section aria-labelledby="contacts-title" className="flex flex-col gap-3">
      <h2 id="contacts-title" className="font-semibold">
        {t('crm.accountContacts')}
      </h2>
      <RecordTable
        kind="contacts"
        records={props.page.items}
        caption={t('crm.accountContacts')}
        t={t}
        locale={props.locale}
      />
      <p className="flex gap-4 text-sm">
        {props.page.next_cursor ? (
          <a href={`/crm/contacts?account=${id}`} className="text-brand-700 underline">
            {t('crm.allContacts')}
          </a>
        ) : null}
        {props.canCreate ? (
          <a href={`/crm/contacts/new?account=${id}`} className="text-brand-700 underline">
            {t('crm.addContact')}
          </a>
        ) : null}
      </p>
    </section>
  );
}

export default async function AccountPage(props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  if (!UUID.test(id)) notFound();
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const session = await requireSession(`/crm/accounts/${id}`);
  const [record, me, choices] = await Promise.all([
    loadRecord(session, 'accounts', id),
    loadMe(),
    loadChoices(session),
  ]);
  if (!record) return <Forbidden title="crm.accounts.title" />;
  const permissions = me?.permissions ?? {};
  const contacts = allows(permissions, 'crm.contact.view')
    ? await loadPage(session, 'contacts', { accountId: id })
    : null;
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <RecordHeader kind="accounts" record={record} t={t} />
      <RecordFields
        kind="accounts"
        record={record}
        shown={accountDisplay(record, { choices, t, locale })}
        t={t}
        locale={locale}
      />
      {contacts ? (
        <AccountContacts
          id={id}
          page={contacts}
          canCreate={allows(permissions, 'crm.contact.create')}
          t={t}
          locale={locale}
        />
      ) : null}
      {allows(permissions, 'crm.account.edit') ? (
        <RecordForm kind="accounts" record={record} choices={choices} />
      ) : null}
    </main>
  );
}
