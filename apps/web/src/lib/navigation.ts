// Main navigation. Permissions from /me only hide links; every page and API call is still checked
// on the server. Admin areas need a tenant-wide grant, as the API does.
import type { MessageKey } from '@lavin/i18n';

export type Permissions = Readonly<Record<string, string>>;

export interface NavigationItem {
  href: string;
  label: MessageKey;
  permission?: string;
  /** Only a grant with this scope shows the link (admin APIs refuse narrower grants). */
  scope?: 'tenant';
}

export const NAVIGATION: readonly NavigationItem[] = [
  { href: '/', label: 'nav.home' },
  { href: '/notifications', label: 'nav.notifications' },
  { href: '/tasks/boards', label: 'nav.boards', permission: 'tasks.board.view' },
  { href: '/inbox', label: 'nav.inbox', permission: 'channels.message.view' },
  { href: '/support/cases', label: 'nav.cases', permission: 'support.case.view' },
  { href: '/crm/leads', label: 'nav.leads', permission: 'crm.lead.view' },
  { href: '/crm/deals', label: 'nav.deals', permission: 'crm.deal.view' },
  { href: '/crm/accounts', label: 'nav.accounts', permission: 'crm.account.view' },
  { href: '/crm/contacts', label: 'nav.contacts', permission: 'crm.contact.view' },
  { href: '/crm/groups', label: 'nav.customerGroups', permission: 'crm.group.view' },
  { href: '/sales/erp-writes', label: 'nav.erpWrites', permission: 'sales.erp_write.approve' },
  { href: '/ai/chat', label: 'nav.aiChat', permission: 'ai.chat.use' },
  { href: '/knowledge', label: 'nav.knowledge', permission: 'ai.knowledge.view' },
  { href: '/cti/scheduled', label: 'cti.scheduled.mine', permission: 'cti.call.dial' },
  { href: '/cti/supervisor', label: 'cti.supervisor.title', permission: 'cti.supervise.monitor' },
  { href: '/cti/transcripts', label: 'callTranscript.title', permission: 'cti.recording.view' },
  { href: '/meetings', label: 'meeting.title', permission: 'meeting.room.join' },
  {
    href: '/meetings/recordings',
    label: 'meetingRecording.title',
    permission: 'meeting.recording.view',
  },
  { href: '/content/brands', label: 'nav.brands', permission: 'content.brand.view' },
  { href: '/content/assets', label: 'nav.assets', permission: 'content.asset.view' },
  { href: '/content/covers', label: 'cover.title', permission: 'content.asset.upload' },
  { href: '/content/videos', label: 'video.title', permission: 'content.asset.view' },
  { href: '/content/briefs', label: 'nav.briefs', permission: 'content.brand.view' },
  { href: '/content/ideas', label: 'nav.ideas', permission: 'content.brand.view' },
  { href: '/content/drafts', label: 'nav.drafts', permission: 'content.draft.view' },
  { href: '/marketing', label: 'nav.marketing', permission: 'marketing.campaign.view' },
  { href: '/marketing/ads', label: 'nav.ads', permission: 'marketing.analytics.view' },
  { href: '/marketing/roi', label: 'nav.roi', permission: 'marketing.analytics.view' },
  { href: '/marketing/seo', label: 'nav.seo', permission: 'marketing.campaign.view' },
  { href: '/marketing/nurture', label: 'nurture.title', permission: 'marketing.campaign.view' },
  // Campaign view covers every role with draft view (matrix); the API also admits draft view alone.
  { href: '/calendar', label: 'nav.calendar', permission: 'marketing.campaign.view' },
  { href: '/analytics', label: 'nav.analytics', permission: 'analytics.dashboard.view' },
  { href: '/analytics/forecast', label: 'forecast.title', permission: 'sales.quota.view' },
  { href: '/analytics/cohorts', label: 'cohort.title', permission: 'analytics.dashboard.view' },
  { href: '/content/templates', label: 'nav.templates', permission: 'content.brand.view' },
  {
    href: '/admin/settings',
    label: 'nav.settings',
    permission: 'admin.settings.view',
    scope: 'tenant',
  },
  {
    href: '/admin/system',
    label: 'nav.system',
    permission: 'admin.settings.view',
    scope: 'tenant',
  },
  {
    href: '/admin/identity',
    label: 'nav.identity',
    permission: 'admin.settings.view',
    scope: 'tenant',
  },
  { href: '/admin/users', label: 'nav.users', permission: 'iam.user.read', scope: 'tenant' },
  {
    href: '/admin/users/groups',
    label: 'nav.groupMappings',
    permission: 'iam.group.map',
    scope: 'tenant',
  },
  { href: '/admin/plugins', label: 'nav.plugins', permission: 'iam.role.manage', scope: 'tenant' },
  {
    href: '/admin/organization',
    label: 'nav.organization',
    permission: 'iam.user.read',
    scope: 'tenant',
  },
  {
    href: '/admin/translations',
    label: 'nav.translations',
    permission: 'admin.settings.change',
    scope: 'tenant',
  },
  { href: '/admin/channels', label: 'nav.channels', permission: 'channels.account.view' },
  {
    href: '/admin/cti',
    label: 'nav.pbx',
    permission: 'cti.connection.configure',
    scope: 'tenant',
  },
  {
    href: '/admin/cti/queues',
    label: 'nav.ctiQueues',
    permission: 'cti.connection.configure',
    scope: 'tenant',
  },
  {
    href: '/admin/ads',
    label: 'nav.adConnectors',
    permission: 'admin.integrations.manage',
    scope: 'tenant',
  },
  {
    href: '/admin/erp',
    label: 'nav.erpConnector',
    permission: 'admin.integrations.manage',
    scope: 'tenant',
  },
  { href: '/admin/ai/prompts', label: 'nav.aiPrompts', permission: 'ai.prompt.view' },
  // Every role with run view also has suite view (matrix); runs are reached from their suite.
  { href: '/eval', label: 'nav.eval', permission: 'eval.suite.view' },
  { href: '/eval/quality', label: 'nav.evalQuality', permission: 'eval.run.view' },
  {
    href: '/admin/ai/models',
    label: 'nav.aiModels',
    permission: 'ai.model.configure',
    scope: 'tenant',
  },
  { href: '/admin/bpm/designer', label: 'nav.bpmDesigner', permission: 'bpm.definition.design' },
  { href: '/admin/bpm/decisions', label: 'nav.bpmDecisions', permission: 'bpm.definition.design' },
  {
    href: '/admin/settings/discounts',
    label: 'discount.title',
    permission: 'bpm.definition.design',
  },
  { href: '/admin/settings/quotas', label: 'quota.title', permission: 'sales.quota.view' },
];

export function allows(permissions: Permissions, permission: string, scope?: 'tenant'): boolean {
  const granted = permissions[permission];
  return scope ? granted === scope : Boolean(granted);
}

export function visibleNavigation(permissions: Permissions): NavigationItem[] {
  return NAVIGATION.filter(
    (item) => !item.permission || allows(permissions, item.permission, item.scope),
  );
}

/** The item for the current path: an exact match, else the longest prefix (not the home link). */
export function activeHref(items: NavigationItem[], path: string): string | undefined {
  const matches = items.filter(
    (item) => item.href === path || (item.href !== '/' && path.startsWith(item.href + '/')),
  );
  return matches.sort((a, b) => b.href.length - a.href.length)[0]?.href;
}
