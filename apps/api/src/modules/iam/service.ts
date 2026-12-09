// Wiring of the identity settings for the API process (T-345): the test action for the settings
// routes, and at start the admin OTP flow binding plus the consumer that applies later changes.
import { consume, type EventBus } from '@lavin/events';
import { IDENTITY_ADMIN_OTP_KEY, type Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import { keycloakDirectory, type ServiceLogin } from '../../../../../packages/http/src/index.ts';
import { SETTING_CHANGED_EVENT } from '../system/index.ts';
import { applyIdentity, identityTests, onIdentityChanged, type IdentityDeps } from './apply.ts';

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
      return consume({
        bus,
        pool: input.pool,
        consumer: 'api-iam',
        eventTypes: [SETTING_CHANGED_EVENT],
        handler: onIdentityChanged(deps),
      });
    },
  };
}
