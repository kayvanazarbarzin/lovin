export { API_PREFIX, buildApp, type AppOptions, type RoutePermission } from './app.ts';
export { contractModules } from './contract-modules.ts';
export { backgroundConsumers, PROCESS_BOARDS, type ConsumerDefinition } from './consumers.ts';
export type { AssistDeps } from './modules/ai/index.ts';
export {
  customerGroupConsumer,
  leadScoringConsumer,
  refreshSalesAnalytics,
} from './modules/crm/index.ts';
export { slaDueHandler, supportRoutes } from './modules/support/index.ts';
export { notifyRoutes } from './modules/notify/index.ts';
export { KnowledgeGateError, runKnowledgeGate, type KnowledgeGateDeps } from './knowledge-gate.ts';
export {
  ProductionEvalError,
  runProductionEval,
  type ProductionEvalDeps,
} from './production-eval.ts';
export { sampleQuality, startQualityMetrics, type QualityMetricsDeps } from './quality-metrics.ts';
export { inboxRouter, inboxRoutes, markSlaBreaches } from './modules/inbox/index.ts';
export {
  dealAmountConsumer,
  dealAmountLocked,
  dealLineRoutes,
  documentConsumer,
  erpRoutes,
  erpWriteRoutes,
  quotaRoutes,
  salesRoutes,
  sendErpWrites,
  syncErpConnectors,
  takeForecastSnapshots,
  type ErpSyncDeps,
} from './modules/sales/index.ts';
export { createTokenVerifier, type Principal, type VerifyToken } from './auth.ts';
export { databaseCheck, natsCheck, type ReadinessCheck } from './health.ts';
export { serviceToken } from '@lavin/http';
// Building blocks for other apps' integration tests (apps/worker runs BPM service tasks against them).
export { createAuditStore } from './modules/audit/index.ts';
export { crmRoutes } from './modules/crm/index.ts';
export {
  ctiRoutes,
  grantVoiceBot,
  purgeExpiredHandoffTurns,
  purgeExpiredRecordings,
  queueCallAnalyses,
  queueCallTranscripts,
  runCallAnalysis,
  runCallTranscription,
  type CallAnalysisDeps,
  type CallTranscriptionDeps,
  type RetentionDeps,
} from './modules/cti/index.ts';
export {
  collectMeetingRecordings,
  JITSI_SECRET,
  jitsiMinter,
  meetingRecordingRoutes,
  meetingRoutes,
  purgeExpiredMeetingRecordings,
  type RecordingIntakeDeps,
} from './modules/meetings/index.ts';
// Browser tests of apps/web (T-116) run the tasks API in-process against real Keycloak tokens.
export { aiRoutes, liveGateway } from './modules/ai/index.ts';
export { broadcastFanout, broadcastRoutes } from './modules/broadcasts/index.ts';
export { channelRoutes } from './modules/channels/index.ts';
export {
  contentRoutes,
  CUE_BAND,
  isPageJob,
  publishDueContent,
  renderPendingContent,
  retryPublishCloses,
  runMediaJob,
  type ContentRenderer,
  type CoverOverlay,
  type CoverOverlayInput,
  type ImageCanvas,
  type MediaRunDeps,
  type PublishJobDeps,
  type RenderBlock,
  type SubtitleCue,
  type RenderedFile,
  type RenderJob,
  type RenderJobDeps,
  type RenderOutcome,
  type TemplateLayout,
} from './modules/content/index.ts';
export { RELEASE_CARD, releaseHook, releaseStepHandlers } from './modules/ai/index.ts';
export {
  CAMPAIGN_CARD,
  campaignHook,
  campaignStageHandlers,
  campaignVisible,
  collectContentMetrics,
  marketingRoutes,
  pullAdConnectors,
  type AdPullDeps,
  refreshAllAttribution,
  stopDueExperiments,
  SEO_EVENTS,
  seoAuditConsumer,
  NURTURE_TRIGGERS,
  nurtureEnrollConsumer,
  runNurture,
  refreshMarketingAnalytics,
  runDueTouchpoints,
  segmentContacts,
  type CampaignRunDeps,
} from './modules/marketing/index.ts';
export { calendarRoutes } from './modules/calendar/index.ts';
export { evalRoutes } from './modules/eval/index.ts';
export {
  analyticsRoutes,
  exportPendingReports,
  type ExportJobDeps,
} from './modules/analytics/index.ts';
export {
  gatewayEmbedder,
  ingestPendingDocuments,
  knowledgeRoutes,
  type IngestDeps,
} from './modules/knowledge/index.ts';
export { settingsRoutes } from './modules/settings/index.ts';
export { workflowRoutes } from './modules/workflows/index.ts';
export {
  adminDirectory,
  grantWorker,
  iamRoutes,
  onRolesChanged,
  recentBreakGlassSignIns,
  syncDirectoryWhenDue,
  watchBreakGlass,
  type DirectorySyncDeps,
} from './modules/iam/index.ts';
export {
  contextKeys,
  deliverPluginEvent,
  pluginClientId,
  pluginRoutes,
  type PluginEventDeliveryDeps,
} from './modules/plugins/index.ts';
export {
  localeRoutes,
  loginAuthorizer,
  organizationRoutes,
  userLocale,
  weekStart,
} from './modules/orgs/index.ts';
export { createTranslationCache, translationRoutes } from './modules/translations/index.ts';
export {
  scanPendingAttachments,
  taskProjector,
  tasksRoutes,
  type FileServices,
  type ScanDeps,
} from './modules/tasks/index.ts';
