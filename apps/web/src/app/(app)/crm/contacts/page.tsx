// Contacts in the caller's scope (T-539).
import { RecordListPage, type Search } from '../../../../features/crm/RecordListPage.tsx';

export const dynamic = 'force-dynamic';

export default async function ContactsPage({ searchParams }: { searchParams: Promise<Search> }) {
  return <RecordListPage kind="contacts" search={await searchParams} />;
}
