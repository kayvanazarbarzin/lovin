// The worker's service principal (T-629, owner 2026-12-28): role `service.worker`, bound to Keycloak
// client `lavin-worker`, with what the service tasks of BPM-LEAD-01 do through /leads (read a lead,
// assign it, set its status) at tenant scope and nothing else. `pnpm org:install` grants it.
import type { ClientBase } from 'pg';
import { grantInstalledService } from './installed-service.ts';

export const WORKER_CLIENT = 'lavin-worker';

export const grantWorker = (tx: ClientBase, tenantId: string) =>
  grantInstalledService(tx, {
    tenantId,
    clientId: WORKER_CLIENT,
    name: 'worker',
    displayName: 'سرویس پس‌زمینه',
    permissions: ['crm.lead.view', 'crm.lead.edit', 'crm.lead.assign'],
  });
