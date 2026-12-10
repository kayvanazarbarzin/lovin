// Keycloak side of the API process: the test action of the identity settings (T-345); at start the
// admin OTP flow binding and the mail server, the consumer that applies later setting changes, the
// one that keeps the admin realm roles in step with role bindings and group mappings (T-346,
// T-347), and the one that keeps Keycloak's mail server on the notification account (T-347).
import { AUTHZ_CHANGED_EVENT } from '@lavin/authz';
import { consume, type EventBus } from '@lavin/events';
import { IDENTITY_ADMIN_OTP_KEY, type Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import { keycloakDirectory, type ServiceLogin } from '../../../../../packages/http/src/index.ts';
import { ACCOUNT_CHANGED_EVENT } from '../channels/index.ts';
import { SETTING_CHANGED_EVENT } from '../system/index.ts';
import { applyIdentity, identityTests, onIdentityChanged, type IdentityDeps } from './apply.ts';
import { applyMail, onMailChanged } from './mail.ts';
import { onRolesChanged } from './realm-roles.ts';

interface Logger {
  warn(details: object, message: string): void;
}

/** The three consumers of this module; each is retried by packages/events until it succeeds. */
async function consumers(deps: IdentityDeps, bus: EventBus) {
  const pool = deps.pool;
  return Promise.all([
    consume({
      bus,
      pool,
      consumer: 'api-iam',
      eventTypes: [SETTING_CHANGED_EVENT],
      handler: onIdentityChanged(deps),
    }),
    consume({
      bus,
      pool,
      consumer: 'api-iam-roles',
      eventTypes: [AUTHZ_CHANGED_EVENT],
      handler: onRolesChanged(deps.directory),
    }),
    consume({
      bus,
      pool,
      consumer: 'api-iam-mail',
      eventTypes: [SETTING_CHANGED_EVENT, ACCOUNT_CHANGED_EVENT],
      handler: onMailChanged(deps),
    }),
  ]);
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
    directory: deps.directory,
    async start(bus: EventBus, log: Logger) {
      // A new realm starts on Keycloak's own browser flow; bind the one the setting asks for.
      await applyIdentity(deps, [IDENTITY_ADMIN_OTP_KEY]).catch((error: unknown) =>
        log.warn({ err: error }, 'identity: admin OTP flow not applied'),
      );
      await applyMail(deps).catch((error: unknown) =>
        log.warn({ err: error }, 'identity: Keycloak mail server not applied'),
      );
      const started = await consumers(deps, bus);
      return { stop: () => Promise.all(started.map((consumer) => consumer.stop())) };
    },
  };
}
