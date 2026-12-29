export {
  applyIdentity,
  identityTests,
  onIdentityChanged,
  type Directory,
  type IdentityDeps,
} from './apply.ts';
export { identityService } from './service.ts';
export { onRolesChanged } from './realm-roles.ts';
export { applyMail, mailSender, onMailChanged } from './mail.ts';
export { iamRoutes, type IamOptions } from './user-routes.ts';
export { adminDirectory, syncDirectoryWhenDue, type DirectorySyncDeps } from './sync.ts';
export { recentBreakGlassSignIns, watchBreakGlass } from './break-glass-watch.ts';
export { grantInstalledService } from './installed-service.ts';
export { grantWorker, WORKER_CLIENT } from './worker-grant.ts';
export {
  closeChangeRequest,
  openChangeRequest,
  removeServiceGrant,
  setServiceGrant,
  SERVICE_ROLE_PREFIX,
  type ServiceGrant,
} from './service-grants.ts';
