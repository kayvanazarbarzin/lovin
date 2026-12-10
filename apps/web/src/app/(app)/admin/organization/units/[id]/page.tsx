// A business unit's members (their home unit) (T-348).
import { MembersPage } from '../../../../../../features/organization/MembersPage.tsx';

export const dynamic = 'force-dynamic';

export default async function UnitPage({ params }: { params: Promise<{ id: string }> }) {
  return <MembersPage kind="unit" id={(await params).id} />;
}
