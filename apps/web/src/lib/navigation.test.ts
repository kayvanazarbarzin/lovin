import { describe, expect, it } from 'vitest';
import { activeHref, visibleNavigation } from './navigation.ts';

const hrefs = (permissions: Record<string, string>) =>
  visibleNavigation(permissions).map((item) => item.href);

describe('permission-aware navigation', () => {
  it('a sales agent sees no admin link', () => {
    expect(hrefs({ 'crm.lead.view': 'assigned', 'crm.deal.view': 'own' })).toEqual(['/']);
  });

  it('a tenant-wide settings grant shows the settings link; a team grant does not', () => {
    expect(hrefs({ 'admin.settings.view': 'tenant' })).toEqual(['/', '/admin/settings']);
    expect(hrefs({ 'admin.settings.view': 'team' })).toEqual(['/']);
  });

  it('process designers see the BPM pages', () => {
    expect(hrefs({ 'bpm.definition.design': 'tenant' })).toEqual([
      '/',
      '/admin/bpm/designer',
      '/admin/bpm/decisions',
      '/admin/settings/discounts',
    ]);
  });

  it('marks the deepest matching link as active', () => {
    const items = visibleNavigation({ 'admin.settings.view': 'tenant' });
    expect(activeHref(items, '/admin/settings/org.locale')).toBe('/admin/settings');
    expect(activeHref(items, '/')).toBe('/');
    expect(activeHref(items, '/admin/settingsx')).toBeUndefined();
  });
});
