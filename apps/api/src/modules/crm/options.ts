import type { CrmRepository } from '@lavin/crm-adapter';
import type { Pool } from 'pg';
import type { AuditStore } from '../audit/index.ts';

export interface CrmOptions {
  pool: Pool;
  audit: AuditStore;
  crm: CrmRepository;
}
