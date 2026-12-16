// Server-side reads of the ERP send requests (T-553). `null` hides the deal's section: the flag is
// off for the tenant or the deal is out of the caller's scope.
import type { Session } from '../../lib/auth/store.ts';
import { readJson } from '../crm/load.ts';
import type { ErpWrite } from './erp-write-model.ts';

export async function loadDealErpWrites(session: Session, dealId: string) {
  return (
    (await readJson<{ items: ErpWrite[] }>(session, `/deals/${dealId}/erp-writes`))?.items ?? null
  );
}
