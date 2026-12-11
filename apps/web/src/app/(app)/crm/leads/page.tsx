// Leads in the caller's scope (T-540).
import { LeadListPage } from '../../../../features/crm/LeadListPage.tsx';

export const dynamic = 'force-dynamic';

export default async function LeadsPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <LeadListPage search={await props.searchParams} />;
}
