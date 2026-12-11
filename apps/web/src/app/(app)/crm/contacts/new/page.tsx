// A new contact (T-539); `?account=` links it to the account it was opened from.
import { NewRecordPage } from '../../../../../features/crm/NewRecordPage.tsx';

export const dynamic = 'force-dynamic';

export default async function NewContactPage(props: {
  searchParams: Promise<{ account?: string | string[] }>;
}) {
  const { account } = await props.searchParams;
  return <NewRecordPage kind="contacts" {...(typeof account === 'string' ? { account } : {})} />;
}
