// The groups of the side navigation and the shape of one link (T-607).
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
  /** One permission, or several of which any shows the link. */
  permission?: string | readonly string[];
  /** Only a grant with this scope shows the link (admin APIs refuse narrower grants). */
  scope?: 'tenant';
}
