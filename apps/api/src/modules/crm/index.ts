export type { CrmOptions } from './options.ts';
export { crmRoutes } from './routes.ts';
export { leadScoringConsumer } from './scoring.ts';
export { customerGroupConsumer } from './group-consumer.ts';
export { groupsOf } from './group-accounts.ts';
export { missingGroups, recordGroups } from './group-lookup.ts';
export { assignmentRulesTest } from './assignment.ts';
export { findContactCard, type ContactCard } from './contact-card.ts';
export { timelineDigest } from './timeline-digest.ts';
export { submitFormLead, type FormLead, type FormLeadResult } from './form-intake.ts';
export { refreshSalesAnalytics } from './analytics.ts';
export { campaignLeadCounts, type CampaignLeadCounts } from './campaign-leads.ts';
export {
  contactWonSince,
  wonAtOf,
  wonDeals,
  type WonDeal,
  type DealLeadLink,
} from './won-deals.ts';
export { FORECAST_CATEGORIES } from './deals.ts';
export { visibleFields as dealFieldsVisible } from './deal-report.ts';
export { dealStageResolver, type DealStageRef } from './deal-stages.ts';
