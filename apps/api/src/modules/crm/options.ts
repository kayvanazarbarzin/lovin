import type { CrmRepository } from '@lavin/crm-adapter';
import type { Pool } from 'pg';
import type { AuditStore } from '../audit/index.ts';

export interface CrmOptions {
  pool: Pool;
  audit: AuditStore;
  crm: CrmRepository;
  /** T-554: true while the deal's amount comes from its product lines (the sales module's). */
  amountLocked?: (tenantId: string, dealId: string) => Promise<boolean>;
}
