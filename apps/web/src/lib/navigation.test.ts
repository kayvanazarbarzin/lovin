import { describe, expect, it } from 'vitest';
import { NAVIGATION } from './navigation-items.ts';
import { activeHref, groupedNavigation, visibleNavigation } from './navigation.ts';

const hrefs = (permissions: Record<string, string>) =>
  visibleNavigation(permissions).map((item) => item.href);

describe('permission-aware navigation', () => {
  it('a sales agent sees the lead and deal links and no admin link (T-540, T-541)', () => {
    expect(hrefs({ 'crm.lead.view': 'assigned', 'crm.deal.view': 'own' })).toEqual([
      '/',
      '/notifications',
      '/crm/leads',
      '/crm/deals',
    ]);
  });

  it('CRM grants in any scope show the account and contact links (T-539)', () => {
    expect(hrefs({ 'crm.account.view': 'assigned', 'crm.contact.view': 'team' })).toEqual([
      '/',
      '/notifications',
      '/crm/accounts',
      '/crm/contacts',
    ]);
  });

  it('a customer-group grant shows the groups link (T-537)', () => {
    expect(hrefs({ 'crm.account.view': 'team', 'crm.group.view': 'tenant' })).toEqual([
      '/',
      '/notifications',
      '/crm/accounts',
      '/crm/groups',
    ]);
  });

  it('a tenant-wide settings grant shows the settings, system and identity links; a team grant does not', () => {
    expect(hrefs({ 'admin.settings.view': 'tenant' })).toEqual([
      '/',
      '/notifications',
      '/admin/settings',
      '/admin/system',
      '/admin/identity',
    ]);
    expect(hrefs({ 'admin.settings.view': 'team' })).toEqual(['/', '/notifications']);
  });

  it('a tenant-wide iam.user.read grant shows the users and organization links', () => {
    expect(hrefs({ 'iam.user.read': 'tenant' })).toEqual([
      '/',
      '/notifications',
      '/admin/users',
      '/admin/organization',
    ]);
    expect(hrefs({ 'iam.user.read': 'team' })).toEqual(['/', '/notifications']);
  });

  it('a tenant-wide iam.group.map grant shows the group mappings link', () => {
    const security = { 'iam.user.read': 'tenant', 'iam.group.map': 'tenant' };
    expect(hrefs(security)).toEqual([
      '/',
      '/notifications',
      '/admin/users',
      '/admin/users/groups',
      '/admin/organization',
    ]);
    expect(hrefs({ 'iam.group.map': 'team' })).toEqual(['/', '/notifications']);
  });

  it('an audit reader sees the audit log link (T-612)', () => {
    expect(hrefs({ 'admin.audit.read': 'tenant' })).toEqual([
      '/',
      '/notifications',
      '/admin/audit',
    ]);
  });

  it('process designers see the BPM pages', () => {
    expect(hrefs({ 'bpm.definition.design': 'tenant' })).toEqual([
      '/',
      '/notifications',
      '/admin/bpm/designer',
      '/admin/bpm/decisions',
      '/admin/settings/discounts',
    ]);
  });

  it('an AI admin sees the AI pages; a sales agent only the chat', () => {
    const aiAdmin = {
      'ai.chat.use': 'tenant',
      'ai.knowledge.view': 'tenant',
      'ai.prompt.view': 'tenant',
      'ai.model.configure': 'tenant',
    };
    expect(hrefs(aiAdmin)).toEqual([
      '/',
      '/notifications',
      '/ai/chat',
      '/knowledge',
      '/admin/ai/prompts',
      '/admin/ai/models',
    ]);
    expect(hrefs({ 'ai.chat.use': 'own' })).toEqual(['/', '/notifications', '/ai/chat']);
  });

  it('shows the EVAL pages to whoever may view suites, in any scope', () => {
    expect(hrefs({ 'eval.suite.view': 'business_unit' })).toEqual(['/', '/notifications', '/eval']);
    expect(hrefs({ 'eval.run.start': 'tenant' })).toEqual(['/', '/notifications']);
  });

  it('marks the deepest matching link as active', () => {
    const items = visibleNavigation({ 'admin.settings.view': 'tenant' });
    expect(activeHref(items, '/admin/settings/org.locale')).toBe('/admin/settings');
    expect(activeHref(items, '/')).toBe('/');
    expect(activeHref(items, '/admin/settingsx')).toBeUndefined();
  });

  it('a person who sees tasks gets the link to their report (T-613)', () => {
    expect(hrefs({ 'tasks.task.view': 'team' })).toEqual([
      '/',
      '/notifications',
      '/analytics/tasks',
    ]);
  });

  it('the broadcast link shows to a sender and to an approver (T-614)', () => {
    const link = ['/', '/notifications', '/broadcasts'];
    expect(hrefs({ 'channels.message.send': 'assigned' })).toEqual(link);
    expect(hrefs({ 'channels.broadcast.approve': 'business_unit' })).toEqual(link);
  });

  it('every link but home and notifications is in one group; empty groups are left out (T-607)', () => {
    expect(NAVIGATION.filter((item) => !item.group).map((item) => item.href)).toEqual([
      '/',
      '/notifications',
    ]);
    const all = groupedNavigation([...NAVIGATION]).flatMap((entry) => entry.items);
    expect(all).toHaveLength(NAVIGATION.length - 2);
    const agent = visibleNavigation({ 'crm.deal.view': 'own', 'channels.message.view': 'own' });
    expect(groupedNavigation(agent).map((entry) => entry.group)).toEqual(['sales', 'contact']);
  });
});
