// Keycloak's outgoing mail server follows the notification e-mail account (T-347, owner decision
// 2026-12-10): the active `notify.email_account` setting names a channel account whose SMTP login
// Keycloak uses for password links. No account, or one that is not active, clears it; so does an
// account that logs in by OAuth2 (T-354): Keycloak gets no password to use, so links are not sent and
// the temporary password stays the way in.
import { loadEmailAccount } from '@lavin/channel-gateway';
import type { EventHandler } from '@lavin/events';
import { activeValues, NOTIFY_EMAIL_ACCOUNT, type Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { MailSender } from '../../../../../packages/http/src/index.ts';
import { ACCOUNT_CHANGED_EVENT } from '../channels/index.ts';
import { SETTING_CHANGED_EVENT } from '../system/index.ts';
import type { Directory } from './apply.ts';

export interface MailDeps {
  pool: Pool;
  kek: Kek;
  directory: Pick<Directory, 'applyMailSender'>;
  tenantId: string;
}

async function notifyAccount(pool: Pool, tenantId: string) {
  const values = await activeValues(pool, tenantId, 'prod', [NOTIFY_EMAIL_ACCOUNT]);
  const id = z.guid().safeParse(values.get(NOTIFY_EMAIL_ACCOUNT)?.value);
  return id.success ? id.data : null;
}

export async function mailSender(deps: Omit<MailDeps, 'directory'>): Promise<MailSender | null> {
  const id = await notifyAccount(deps.pool, deps.tenantId);
  const account = id ? await loadEmailAccount(deps.pool, deps.kek, { id }) : null;
  if (!account || account.tenantId !== deps.tenantId) return null;
  const { from, smtp } = account.settings;
  if (account.settings.auth.type !== 'password' || !smtp.password) return null;
  return {
    from,
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    user: smtp.user,
    password: smtp.password,
  };
}

export async function applyMail(deps: MailDeps) {
  await deps.directory.applyMailSender(await mailSender(deps));
}

/** The setting changed, or a version of the account it names became active or was rolled back. */
export function onMailChanged(deps: MailDeps): EventHandler {
  return async (event) => {
    if (event.tenant_id !== deps.tenantId) return;
    if (event.event_type === SETTING_CHANGED_EVENT && event.payload['key'] === NOTIFY_EMAIL_ACCOUNT)
      return applyMail(deps);
    if (event.event_type !== ACCOUNT_CHANGED_EVENT) return;
    if (event.aggregate_id === (await notifyAccount(deps.pool, deps.tenantId)))
      await applyMail(deps);
  };
}
