// A team's members (T-348).
import { MembersPage } from '../../../../../../features/organization/MembersPage.tsx';

export const dynamic = 'force-dynamic';

export default async function TeamPage({ params }: { params: Promise<{ id: string }> }) {
  return <MembersPage kind="team" id={(await params).id} />;
}
