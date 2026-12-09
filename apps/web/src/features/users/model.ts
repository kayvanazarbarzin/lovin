// Shapes of /admin/users* (T-346) and the messages of a role change.
import type { MessageKey, Translate } from '@lavin/i18n';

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
  return t(REFUSALS[outcome.code] ?? 'common.error');
}

export const sameBinding = (left: Binding, right: Binding) =>
  left.role_id === right.role_id &&
  left.scope_type === right.scope_type &&
  left.scope_id === right.scope_id;
