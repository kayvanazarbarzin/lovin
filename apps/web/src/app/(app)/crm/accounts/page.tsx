// Accounts in the caller's scope (T-539).
import { RecordListPage, type Search } from '../../../../features/crm/RecordListPage.tsx';

export const dynamic = 'force-dynamic';

export default async function AccountsPage({ searchParams }: { searchParams: Promise<Search> }) {
  return <RecordListPage kind="accounts" search={await searchParams} />;
}
