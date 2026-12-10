import type { Pool } from 'pg';
import type { AuditStore } from '../audit/index.ts';

export interface EvalOptions {
  pool: Pool;
  audit: AuditStore;
}
