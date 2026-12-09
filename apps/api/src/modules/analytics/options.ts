import type { ObjectStore } from '@lavin/files';
import type { Pool } from 'pg';
import type { AuditStore } from '../audit/index.ts';

export interface AnalyticsOptions {
  pool: Pool;
  audit: AuditStore;
  /** Object storage for export downloads; null answers 503 STORAGE_NOT_CONFIGURED. */
  files?: { store: Pick<ObjectStore, 'downloadUrl'> } | null;
}

/** Reads every dashboard figure and drilldown row, each within its own scope. */
export const DASHBOARD = 'analytics.dashboard.view';
/** Money figures (won amount) on top of the dashboard scope. */
export const FINANCIAL = 'analytics.financial.view';
/** Personal data of leads (name, phone, e-mail, company) in drilldowns. */
export const LEAD_PII = 'crm.lead.export';
/** CSV exports of dashboard tables and drilldowns (T-331), built in the dashboard scope. */
export const EXPORT = 'analytics.data.export';
