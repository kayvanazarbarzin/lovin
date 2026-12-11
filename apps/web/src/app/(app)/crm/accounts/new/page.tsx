// A new account (T-539).
import { NewRecordPage } from '../../../../../features/crm/NewRecordPage.tsx';

export const dynamic = 'force-dynamic';

export default function NewAccountPage() {
  return <NewRecordPage kind="accounts" />;
}
