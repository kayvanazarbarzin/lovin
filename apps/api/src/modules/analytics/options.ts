import type { Pool } from 'pg';
import type { AuditStore } from '../audit/index.ts';

export interface AnalyticsOptions {
  pool: Pool;
  audit: AuditStore;
}

/** Reads every dashboard figure and drilldown row, each within its own scope. */
export const DASHBOARD = 'analytics.dashboard.view';
/** Money figures (won amount) on top of the dashboard scope. */
export const FINANCIAL = 'analytics.financial.view';
/** Personal data of leads (name, phone, e-mail, company) in drilldowns. */
export const LEAD_PII = 'crm.lead.export';
