// The route modules that need the CRM (ADR-001): CRM records, sales documents, the deal's product
// lines (T-554: the deal amount follows them, so the CRM's PATCH asks the sales module), the ERP
// write requests (T-553) and, with Jitsi configured, meetings.
import type { CrmRepository } from '@lavin/crm-adapter';
import type { Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import type { AuditStore } from './modules/audit/index.ts';
import { crmRoutes } from './modules/crm/index.ts';
import { jitsiMinter, meetingRoutes, type JitsiConfig } from './modules/meetings/index.ts';
import {
  dealAmountLocked,
  dealLineRoutes,
  erpWriteRoutes,
  salesRoutes,
} from './modules/sales/index.ts';

export interface CrmModuleOptions {
  pool: Pool;
  audit: AuditStore;
  crm: CrmRepository;
  kek: Kek;
  jitsi: JitsiConfig | null;
}

export function crmModules({ jitsi, ...options }: CrmModuleOptions) {
  const { pool, audit, crm, kek } = options;
  const meetings = jitsi
    ? [meetingRoutes({ pool, audit, crm, minter: jitsiMinter({ pool, kek, config: jitsi }) })]
    : [];
  return [
    crmRoutes({ pool, audit, crm, amountLocked: dealAmountLocked(pool) }),
    salesRoutes(options),
    dealLineRoutes({ pool, audit, crm }),
    erpWriteRoutes({ pool, audit, crm }),
    ...meetings,
  ];
}
