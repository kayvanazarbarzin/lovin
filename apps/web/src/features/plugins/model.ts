// Shapes of /admin/plugins (T-545, ADR-012 §4) and the messages of a plugin switch.
import type { MessageKey } from '@lavin/i18n';
import type { BindingScope } from '../users/model.ts';
import type { ScopeTargets } from '../users/BindingAdder.tsx';

export interface PluginGrant {
  permissions: string[];
  scope_type: BindingScope;
  scope_id: string | null;
}

export type ChangeStatus = 'applied' | 'pending_approval' | 'rejected';

export interface PluginView {
  id: string;
  name: string;
  version: string;
  publisher: string;
  license: string;
  permissions: string[];
  egress: string[];
  installed_at: string;
  tenant:
    | (PluginGrant & {
        enabled: boolean;
        plugin_version: string;
        client_id: string;
        changed_at: string;
      })
    | null;
  pending: (PluginGrant & { id: string; requested_by: string; created_at: string }) | null;
}

export interface PluginsView {
  plugins: PluginView[];
  choices: ScopeTargets;
}

/** Plugin refusals; the shared ones (second approver, stale request) keep their account text. */
export const PLUGIN_REFUSALS: Record<string, MessageKey> = {
  PLUGIN_NOT_FOUND: 'plugins.error.notFound',
  PLUGIN_NOT_ENABLED: 'plugins.error.notEnabled',
  PERMISSION_NOT_ALLOWED: 'plugins.error.permission',
  PERMISSION_NOT_DECLARED: 'plugins.error.permission',
  UNKNOWN_PERMISSION: 'plugins.error.permission',
  UNKNOWN_SCOPE: 'plugins.error.scope',
  REQUEST_PENDING: 'plugins.error.pending',
  DIRECTORY_UNAVAILABLE: 'plugins.error.directory',
  DIRECTORY_NOT_CONFIGURED: 'users.error.directory',
  AUTHZ_DENIED: 'common.forbidden',
  VALIDATION_FAILED: 'plugins.error.invalid',
};

const DONE: Record<ChangeStatus, MessageKey> = {
  applied: 'plugins.done.applied',
  pending_approval: 'plugins.done.pending',
  rejected: 'plugins.done.rejected',
};

export const doneMessage = (status: ChangeStatus) => DONE[status] ?? 'plugins.done.applied';

// Plugin UI slots (T-547).
export type Slot = 'lead.panel' | 'deal.panel' | 'case.panel' | 'settings.section' | 'nav.entry';
export type RecordType = 'lead' | 'deal' | 'case';

export interface PluginFrameView {
  plugin_id: string;
  name: string;
  origin: string;
  src: string;
  token: string;
  expires_at: string;
}

export interface PluginUi {
  origins: string[];
  nav: { plugin_id: string; name: string }[];
}

const ORIGIN = /^https?:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/u;
export const PLUGIN_ID = /^[a-z][a-z0-9.-]{0,99}$/u;

export function framable(origin: string, webUrl: URL): boolean {
  return ORIGIN.test(origin) && new URL(origin).hostname !== webUrl.hostname;
}

/** The CSP the (app) layout sets: the same on every page, so soft navigation never narrows it. */
export function frameSourcePolicy(origins: string[]): string {
  return ["frame-src 'self'", ...origins].join(' ');
}
