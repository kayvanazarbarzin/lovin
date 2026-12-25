// Main navigation. Permissions from /me only hide links; every page and API call is still checked
// on the server. Admin areas need a tenant-wide grant, as the API does.
import { GROUPS, type NavigationItem } from './navigation-groups.ts';
import { NAVIGATION } from './navigation-items.ts';

export type { NavigationItem };
export type Permissions = Readonly<Record<string, string>>;

export function allows(permissions: Permissions, permission: string, scope?: 'tenant'): boolean {
  const granted = permissions[permission];
  return scope ? granted === scope : Boolean(granted);
}

export function visibleNavigation(permissions: Permissions): NavigationItem[] {
  return NAVIGATION.filter(
    ({ permission, scope }) =>
      !permission || [permission].flat().some((one) => allows(permissions, one, scope)),
  );
}

/** The visible items by group; a group without a visible item is left out. */
export function groupedNavigation(items: NavigationItem[]) {
  return GROUPS.map((group) => ({
    group,
    items: items.filter((item) => item.group === group),
  })).filter((entry) => entry.items.length > 0);
}

/** The item for the current path: an exact match, else the longest prefix (not the home link). */
export function activeHref(items: NavigationItem[], path: string): string | undefined {
  const matches = items.filter(
    (item) => item.href === path || (item.href !== '/' && path.startsWith(item.href + '/')),
  );
  return matches.sort((a, b) => b.href.length - a.href.length)[0]?.href;
}
