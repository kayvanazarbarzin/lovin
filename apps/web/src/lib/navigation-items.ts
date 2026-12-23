// The links of the main navigation and the group each belongs to; `navigation.ts` filters them.
import type { MessageKey } from '@lavin/i18n';

/** Groups of the side navigation, in the order shown (T-607). */
export const GROUPS = [
  'work',
  'sales',
  'contact',
  'content',
  'marketing',
  'reports',
  'ai',
  'admin',
  'connections',
] as const;

export interface NavigationItem {
  href: string;
  label: MessageKey;
  /** Home and notifications stand on their own above the groups. */
  group?: (typeof GROUPS)[number];
  permission?: string;
  /** Only a grant with this scope shows the link (admin APIs refuse narrower grants). */
  scope?: 'tenant';
}

export const NAVIGATION: readonly NavigationItem[] = [
  { href: '/', label: 'nav.home' },
  { href: '/notifications', label: 'nav.notifications' },
  { href: '/tasks/boards', group: 'work', label: 'nav.boards', permission: 'tasks.board.view' },
  { href: '/inbox', group: 'contact', label: 'nav.inbox', permission: 'channels.message.view' },
  { href: '/support/cases', group: 'contact', label: 'nav.cases', permission: 'support.case.view' },
  { href: '/crm/leads', group: 'sales', label: 'nav.leads', permission: 'crm.lead.view' },
  { href: '/crm/deals', group: 'sales', label: 'nav.deals', permission: 'crm.deal.view' },
  { href: '/crm/accounts', group: 'sales', label: 'nav.accounts', permission: 'crm.account.view' },
  { href: '/crm/contacts', group: 'sales', label: 'nav.contacts', permission: 'crm.contact.view' },
  {
    href: '/crm/groups',
    group: 'sales',
    label: 'nav.customerGroups',
    permission: 'crm.group.view',
  },
  {
    href: '/sales/erp-writes',
    group: 'sales',
    label: 'nav.erpWrites',
    permission: 'sales.erp_write.approve',
  },
  { href: '/ai/chat', group: 'work', label: 'nav.aiChat', permission: 'ai.chat.use' },
  { href: '/knowledge', group: 'work', label: 'nav.knowledge', permission: 'ai.knowledge.view' },
  {
    href: '/cti/scheduled',
    group: 'contact',
    label: 'cti.scheduled.mine',
    permission: 'cti.call.dial',
  },
  {
    href: '/cti/supervisor',
    group: 'contact',
    label: 'cti.supervisor.title',
    permission: 'cti.supervise.monitor',
  },
  {
    href: '/cti/transcripts',
    group: 'contact',
    label: 'callTranscript.title',
    permission: 'cti.recording.view',
  },
  { href: '/meetings', group: 'contact', label: 'meeting.title', permission: 'meeting.room.join' },
  {
    href: '/meetings/recordings',
    group: 'contact',
    label: 'meetingRecording.title',
    permission: 'meeting.recording.view',
  },
  {
    href: '/content/brands',
    group: 'content',
    label: 'nav.brands',
    permission: 'content.brand.view',
  },
  {
    href: '/content/assets',
    group: 'content',
    label: 'nav.assets',
    permission: 'content.asset.view',
  },
  {
    href: '/content/covers',
    group: 'content',
    label: 'cover.title',
    permission: 'content.asset.upload',
  },
  {
    href: '/content/videos',
    group: 'content',
    label: 'video.title',
    permission: 'content.asset.view',
  },
  {
    href: '/content/briefs',
    group: 'content',
    label: 'nav.briefs',
    permission: 'content.brand.view',
  },
  {
    href: '/content/ideas',
    group: 'content',
    label: 'nav.ideas',
    permission: 'content.brand.view',
  },
  {
    href: '/content/drafts',
    group: 'content',
    label: 'nav.drafts',
    permission: 'content.draft.view',
  },
  {
    href: '/marketing',
    group: 'marketing',
    label: 'nav.marketing',
    permission: 'marketing.campaign.view',
  },
  {
    href: '/marketing/ads',
    group: 'marketing',
    label: 'nav.ads',
    permission: 'marketing.analytics.view',
  },
  {
    href: '/marketing/roi',
    group: 'marketing',
    label: 'nav.roi',
    permission: 'marketing.analytics.view',
  },
  {
    href: '/marketing/seo',
    group: 'marketing',
    label: 'nav.seo',
    permission: 'marketing.campaign.view',
  },
  {
    href: '/marketing/nurture',
    group: 'marketing',
    label: 'nurture.title',
    permission: 'marketing.campaign.view',
  },
  // Campaign view covers every role with draft view (matrix); the API also admits draft view alone.
  {
    href: '/calendar',
    group: 'work',
    label: 'nav.calendar',
    permission: 'marketing.campaign.view',
  },
  {
    href: '/analytics',
    group: 'reports',
    label: 'nav.analytics',
    permission: 'analytics.dashboard.view',
  },
  {
    href: '/analytics/forecast',
    group: 'reports',
    label: 'forecast.title',
    permission: 'sales.quota.view',
  },
  {
    href: '/analytics/cohorts',
    group: 'reports',
    label: 'cohort.title',
    permission: 'analytics.dashboard.view',
  },
  {
    href: '/content/templates',
    group: 'content',
    label: 'nav.templates',
    permission: 'content.brand.view',
  },
  {
    href: '/admin/settings',
    group: 'admin',
    label: 'nav.settings',
    permission: 'admin.settings.view',
    scope: 'tenant',
  },
  {
    href: '/admin/system',
    group: 'admin',
    label: 'nav.system',
    permission: 'admin.settings.view',
    scope: 'tenant',
  },
  {
    href: '/admin/identity',
    group: 'admin',
    label: 'nav.identity',
    permission: 'admin.settings.view',
    scope: 'tenant',
  },
  {
    href: '/admin/users',
    group: 'admin',
    label: 'nav.users',
    permission: 'iam.user.read',
    scope: 'tenant',
  },
  {
    href: '/admin/users/groups',
    group: 'admin',
    label: 'nav.groupMappings',
    permission: 'iam.group.map',
    scope: 'tenant',
  },
  {
    href: '/admin/plugins',
    group: 'admin',
    label: 'nav.plugins',
    permission: 'iam.role.manage',
    scope: 'tenant',
  },
  {
    href: '/admin/organization',
    group: 'admin',
    label: 'nav.organization',
    permission: 'iam.user.read',
    scope: 'tenant',
  },
  {
    href: '/admin/translations',
    group: 'admin',
    label: 'nav.translations',
    permission: 'admin.settings.change',
    scope: 'tenant',
  },
  {
    href: '/admin/channels',
    group: 'connections',
    label: 'nav.channels',
    permission: 'channels.account.view',
  },
  {
    href: '/admin/cti',
    group: 'connections',
    label: 'nav.pbx',
    permission: 'cti.connection.configure',
    scope: 'tenant',
  },
  {
    href: '/admin/cti/queues',
    group: 'connections',
    label: 'nav.ctiQueues',
    permission: 'cti.connection.configure',
    scope: 'tenant',
  },
  {
    href: '/admin/ads',
    group: 'connections',
    label: 'nav.adConnectors',
    permission: 'admin.integrations.manage',
    scope: 'tenant',
  },
  {
    href: '/admin/erp',
    group: 'connections',
    label: 'nav.erpConnector',
    permission: 'admin.integrations.manage',
    scope: 'tenant',
  },
  { href: '/admin/ai/prompts', group: 'ai', label: 'nav.aiPrompts', permission: 'ai.prompt.view' },
  // Every role with run view also has suite view (matrix); runs are reached from their suite.
  { href: '/eval', group: 'ai', label: 'nav.eval', permission: 'eval.suite.view' },
  { href: '/eval/quality', group: 'ai', label: 'nav.evalQuality', permission: 'eval.run.view' },
  {
    href: '/admin/ai/models',
    group: 'ai',
    label: 'nav.aiModels',
    permission: 'ai.model.configure',
    scope: 'tenant',
  },
  {
    href: '/admin/bpm/designer',
    group: 'admin',
    label: 'nav.bpmDesigner',
    permission: 'bpm.definition.design',
  },
  {
    href: '/admin/bpm/decisions',
    group: 'admin',
    label: 'nav.bpmDecisions',
    permission: 'bpm.definition.design',
  },
  {
    href: '/admin/settings/discounts',
    group: 'admin',
    label: 'discount.title',
    permission: 'bpm.definition.design',
  },
  {
    href: '/admin/settings/quotas',
    group: 'sales',
    label: 'quota.title',
    permission: 'sales.quota.view',
  },
];
