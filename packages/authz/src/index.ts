export {
  AuthzDeniedError,
  buildAccess,
  emptyAccess,
  grantsOf,
  hasPermission,
  requirePermission,
  SCOPE_TYPES,
  type Access,
  type AccessInput,
  type AuthzPrincipal,
  type FieldMode,
  type FieldPolicyRow,
  type Grant,
  type OrgContext,
  type PermissionRow,
  type Restriction,
  type ScopeType,
} from './access.ts';
export {
  AUTHZ_CHANGED_EVENT,
  createAuthorizer,
  onAuthzChanged,
  type Authorizer,
  type AuthorizerOptions,
} from './authorizer.ts';
export { applyFieldPolicy } from './field-policy.ts';
export { bindBootstrapAdmin } from './bootstrap.ts';
export { loadAccess, type Database } from './load.ts';
export { parseMatrix, seedMatrix, TEMPLATE_ROLES, type Matrix, type SeedResult } from './matrix.ts';
export {
  scopeFilter,
  type ScopeColumns,
  type ScopeFilterOptions,
  type SqlFragment,
} from './scope-filter.ts';
