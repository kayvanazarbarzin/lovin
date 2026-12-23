'use client';
// Side navigation (T-607): home and notifications, then the areas as native disclosure groups. A
// short menu shows everything; a long one opens only the group of the current page.
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { activeHref, groupedNavigation, type NavigationItem } from '../../lib/navigation.ts';
import { useT } from './LocaleProvider.tsx';

/** Up to this many links every group starts open: a sales agent needs no extra press. */
const SHORT_MENU = 14;

const LINK =
  'block truncate rounded-control px-3 py-2 text-sm text-ink hover:bg-subtle aria-[current=page]:bg-subtle aria-[current=page]:font-semibold aria-[current=page]:text-brand-700';

/** A plugin's own page (T-547): its name comes from the plugin, not from Lavin's messages. */
export interface PluginLink {
  href: string;
  name: string;
}

function NavLink(props: { href: string; current: boolean; children: ReactNode }) {
  return (
    <li>
      <a href={props.href} aria-current={props.current ? 'page' : undefined} className={LINK}>
        {props.children}
      </a>
    </li>
  );
}

function Group(props: { title: string; open: boolean; children: ReactNode }) {
  return (
    <details open={props.open}>
      <summary className="rounded-control px-3 py-2 text-sm font-semibold text-muted hover:bg-subtle">
        {props.title}
      </summary>
      <ul className="flex flex-col gap-1 ps-3">{props.children}</ul>
    </details>
  );
}

/** The current page's link carries aria-current. */
export function Navigation(props: { items: NavigationItem[]; plugins?: PluginLink[] }) {
  const { items, plugins = [] } = props;
  const path = usePathname();
  const current = activeHref(items, path);
  const t = useT();
  const short = items.length + plugins.length <= SHORT_MENU;
  const link = (item: NavigationItem) => (
    <NavLink key={item.href} href={item.href} current={item.href === current}>
      {t(item.label)}
    </NavLink>
  );
  return (
    <nav aria-label={t('nav.label')} className="flex flex-col gap-1 p-3">
      <ul className="flex flex-col gap-1">{items.filter((item) => !item.group).map(link)}</ul>
      {groupedNavigation(items).map((entry) => (
        <Group
          key={entry.group}
          title={t(`nav.group.${entry.group}`)}
          open={short || entry.items.some((item) => item.href === current)}
        >
          {entry.items.map(link)}
        </Group>
      ))}
      {plugins.length > 0 ? (
        <Group
          title={t('plugins.title')}
          open={short || plugins.some((plugin) => plugin.href === path)}
        >
          {plugins.map((plugin) => (
            <NavLink key={plugin.href} href={plugin.href} current={plugin.href === path}>
              <bdi>{plugin.name}</bdi>
            </NavLink>
          ))}
        </Group>
      ) : null}
    </nav>
  );
}
