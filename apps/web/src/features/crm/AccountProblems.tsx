// The table of the accounts-to-fix page (T-583): each account in the caller's scope whose stored
// values break today's rules, with the reasons in the account form's words and a link to fix it.
import type { Translate } from '@lavin/i18n';
import { DataTable } from '@lavin/ui';
import { problemLabels, type AccountProblem } from './account-problem-model.ts';

const HEADS = ['crm.accountProblems.account', 'crm.accountProblems.problems'] as const;

function ProblemRow({ item, t }: { item: AccountProblem; t: Translate }) {
  return (
    <tr className="border-b border-line align-top">
      <td>
        <a href={`/crm/accounts/${item.account_id}`} className="text-brand-700 underline">
          <bdi>{item.name ?? '—'}</bdi>
        </a>
      </td>
      <td>
        <ul className="flex flex-col gap-1">
          {problemLabels(item.problems).map((key) => (
            <li key={key}>{t(key)}</li>
          ))}
        </ul>
      </td>
    </tr>
  );
}

export function AccountProblemTable({ items, t }: { items: AccountProblem[]; t: Translate }) {
  if (items.length === 0)
    return <p className="text-sm text-muted">{t('crm.accountProblems.none')}</p>;
  return (
    <DataTable data-testid="account-problems">
      <caption className="sr-only">{t('crm.accountProblems.title')}</caption>
      <thead>
        <tr className="border-b border-line">
          {HEADS.map((key) => (
            <th scope="col" key={key}>
              {t(key)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {items.map((item) => (
          <ProblemRow key={item.account_id} item={item} t={t} />
        ))}
      </tbody>
    </DataTable>
  );
}
