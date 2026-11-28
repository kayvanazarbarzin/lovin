import type { CrmRepository } from '@lavin/crm-adapter';
import type { Pool } from 'pg';
import type { AuditStore } from '../audit/index.ts';
import type { Minter } from './jitsi.ts';

export interface MeetingOptions {
  pool: Pool;
  audit: AuditStore;
  crm: CrmRepository;
  minter: Minter;
}
