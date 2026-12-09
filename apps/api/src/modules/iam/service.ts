// Keycloak side of the API process: the test action of the identity settings (T-345); at start the
// admin OTP flow binding, the consumer that applies later setting changes, and the one that keeps
// the admin realm roles in step with role bindings (T-346).
import { AUTHZ_CHANGED_EVENT } from '@lavin/authz';
import { consume, type EventBus } from '@lavin/events';
import { IDENTITY_ADMIN_OTP_KEY, type Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import { keycloakDirectory, type ServiceLogin } from '../../../../../packages/http/src/index.ts';
import { SETTING_CHANGED_EVENT } from '../system/index.ts';
import { applyIdentity, identityTests, onIdentityChanged, type IdentityDeps } from './apply.ts';
import { onRolesChanged } from './realm-roles.ts';

interface Logger {
  warn(details: object, message: string): void;
}

export function identityService(input: {
  pool: Pool;
  kek: Kek;
  login: ServiceLogin;
  tenantId: string;
}) {
  const deps: IdentityDeps = { ...input, directory: keycloakDirectory(input.login) };
  return {
    testActions: identityTests(deps),
    async start(bus: EventBus, log: Logger) {
      // A new realm starts on Keycloak's own browser flow; bind the one the setting asks for.
      await applyIdentity(deps, [IDENTITY_ADMIN_OTP_KEY]).catch((error: unknown) =>
        log.warn({ err: error }, 'identity: admin OTP flow not applied'),
      );
      const settings = await consume({
        bus,
        pool: input.pool,
        consumer: 'api-iam',
        eventTypes: [SETTING_CHANGED_EVENT],
        handler: onIdentityChanged(deps),
      });
      const roles = await consume({
        bus,
        pool: input.pool,
        consumer: 'api-iam-roles',
        eventTypes: [AUTHZ_CHANGED_EVENT],
        handler: onRolesChanged(deps.directory),
      });
      return { stop: () => Promise.all([settings.stop(), roles.stop()]) };
    },
  };
}
