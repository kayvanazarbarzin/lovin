// Accounts to fix (T-583): accounts in the caller's scope whose stored values break today's rules
// (a customer type or tier outside the tenant's lists; in Iran a province outside the list or a
// postal code that is not ten digits), from GET /accounts/problems. Read-only: each row links to
// the account, where the field is fixed or emptied (T-581). The API decides permission and scope.
import { AccountProblemTable } from '../../../../../features/crm/AccountProblems.tsx';
import {
  nextProblemsHref,
  type AccountProblem,
} from '../../../../../features/crm/account-problem-model.ts';
import { readJson } from '../../../../../features/crm/load.ts';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { getT } from '../../../../../lib/locale.ts';
import { requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function AccountProblemsPage(props: {
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const [t, { cursor }] = await Promise.all([getT(), props.searchParams]);
  const session = await requireSession('/crm/accounts/problems');
  const params = new URLSearchParams({ limit: '50' });
  if (typeof cursor === 'string') params.set('cursor', cursor.slice(0, 2000));
  const page = await readJson<{ items: AccountProblem[]; next_cursor: string | null }>(
    session,
    `/accounts/problems?${params.toString()}`,
  );
  if (!page) return <Forbidden title="crm.accountProblems.title" />;
  const next = nextProblemsHref(page.next_cursor);
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <a href="/crm/accounts" className="text-sm text-brand-700 underline">
          {t('crm.accounts.back')}
        </a>
        <h1 className="text-xl font-semibold">{t('crm.accountProblems.title')}</h1>
        <p className="text-sm text-muted">{t('crm.accountProblems.intro')}</p>
      </header>
      <AccountProblemTable items={page.items} t={t} />
      {next ? (
        <a href={next} className="text-sm text-brand-700 underline">
          {t('crm.next')}
        </a>
      ) : null}
    </main>
  );
}
