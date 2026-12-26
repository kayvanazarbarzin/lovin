// Shapes of /admin/users* (T-346) and the messages of a role change.
import type { MessageKey, Translate } from '@lavin/i18n';
import { problemKey } from '../../lib/problems.ts';

export interface UserSummary {
  id: string;
  username: string;
  display_name: string;
  email: string | null;
  source: 'ad' | 'local';
  status: 'active' | 'disabled';
  directory_active: boolean;
}

export type BindingScope = 'tenant' | 'business_unit' | 'team';

export const SCOPE_LABEL: Record<BindingScope, MessageKey> = {
  tenant: 'users.scope.tenant',
  business_unit: 'users.scope.business_unit',
  team: 'users.scope.team',
};

export interface Binding {
  role_id: string;
  scope_type: BindingScope;
  scope_id: string | null;
}

export interface RolesView {
  user: UserSummary;
  etag: string;
  bindings: (Binding & { id: string; valid_until: string | null })[];
  pending: { id: string; requested_by: string; created_at: string; bindings: Binding[] } | null;
  choices: {
    roles: { id: string; key: string; name: string; sensitive: boolean }[];
    business_units: { id: string; name: string }[];
    teams: { id: string; name: string; business_unit_id: string }[];
  };
}

export type RoleOutcome =
  { ok: true; status: 'applied' | 'pending_approval' } | { ok: false; code: string };

const REFUSALS: Record<string, MessageKey> = {
  SELF_ROLE_CHANGE: 'users.error.self',
  SECOND_APPROVER_REQUIRED: 'users.error.secondApprover',
  BREAK_GLASS_FIXED: 'users.error.breakGlass',
  BINDINGS_CHANGED: 'users.error.changed',
  REQUEST_STALE: 'users.error.changed',
  REQUEST_NOT_FOUND: 'users.error.changed',
  DUPLICATE_BINDING: 'users.error.duplicate',
};

export function roleOutcomeMessage(outcome: RoleOutcome, t: Translate): string {
  if (outcome.ok)
    return t(outcome.status === 'applied' ? 'users.done.applied' : 'users.done.pending');
  return t(problemKey(REFUSALS, { code: outcome.code }));
}

export const sameBinding = (left: Binding, right: Binding) =>
  left.role_id === right.role_id &&
  left.scope_type === right.scope_type &&
  left.scope_id === right.scope_id;

/** How a password is set (T-347): a temporary one the admin types, or a link Keycloak e-mails. */
export type PasswordChoice = { method: 'temporary'; value: string } | { method: 'email' };
export type Delivery = 'set' | 'emailed' | 'email_failed';

export interface NewUser {
  username: string;
  first_name: string;
  last_name: string;
  email: string | null;
  password: PasswordChoice;
}

export type Done<T> = { ok: true; value: T } | { ok: false; code: string };

export interface GroupMapping extends Binding {
  id: string;
  group_ref: string;
}

export interface GroupMappingsView {
  mappings: GroupMapping[];
  pending: (GroupMapping & { requested_by: string; created_at: string })[];
  choices: RolesView['choices'] & { groups: string[] };
}

const ACCOUNT_REFUSALS: Record<string, MessageKey> = {
  SELF_ACCOUNT_CHANGE: 'users.error.selfAccount',
  BREAK_GLASS_FIXED: 'users.error.breakGlassAccount',
  ACCOUNT_EXISTS: 'users.error.accountExists',
  PASSWORD_POLICY: 'users.error.passwordPolicy',
  EMAIL_REQUIRED: 'users.error.emailRequired',
  EMAIL_NOT_SENT: 'users.error.emailNotSent',
  NOT_LOCAL_ACCOUNT: 'users.error.notLocal',
  DIRECTORY_UNAVAILABLE: 'users.error.directory',
  MAPPING_EXISTS: 'groups.error.exists',
  REQUEST_PENDING: 'groups.error.pending',
  REQUEST_STALE: 'groups.error.stale',
  REQUEST_NOT_FOUND: 'groups.error.stale',
  MAPPING_NOT_FOUND: 'groups.error.stale',
  SECOND_APPROVER_REQUIRED: 'users.error.secondApprover',
  VALIDATION_FAILED: 'users.error.invalid',
};

/** The message of a refused account or group change; `own` names a page's own codes first. */
export const refusalMessage = (code: string, t: Translate, own: Record<string, MessageKey> = {}) =>
  t(problemKey({ ...ACCOUNT_REFUSALS, ...own }, { code }));
