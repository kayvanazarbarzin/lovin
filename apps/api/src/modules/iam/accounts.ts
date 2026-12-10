// Local accounts and sessions (T-347) through Keycloak as lavin-admin-api. Keycloak is written
// first, then Lavin: a retry heals a half-done change. A disabled profile gets no access in Lavin
// (packages/authz); a local account is also disabled in Keycloak. AD accounts are disabled in AD;
// here they only lose Lavin access. Nobody acts on their own account or on the break-glass one.
import type { Pool } from 'pg';
import { transaction } from '../../db.ts';
import { setProfileStatus, syncIdentity, type Identity } from '../orgs/index.ts';
import type { NewUserBody, PasswordInput } from './account-schema.ts';
import type { Directory } from './apply.ts';
import { findUser, isBreakGlass, type Profile } from './bindings.ts';
import { auditIam, authzChanged, refused, type Caller, type Refusal } from './record.ts';

export type AccountDirectory = Pick<
  Directory,
  'createUser' | 'setTemporaryPassword' | 'emailPasswordLink' | 'setEnabled' | 'endSessions'
>;
export interface AccountDeps {
  pool: Pool;
  directory: AccountDirectory;
}
type Delivery = 'set' | 'emailed' | 'email_failed';

const POLICY = refused(422, 'PASSWORD_POLICY');

async function record(deps: AccountDeps, caller: Caller, row: Parameters<typeof auditIam>[2]) {
  await transaction(deps.pool, (tx) => auditIam(tx, caller, row));
}

/** The target, or why the caller may not act on it. */
async function target(deps: AccountDeps, caller: Caller, userId: string) {
  const user = await findUser(deps.pool, caller.access.tenantId, userId);
  if (!user) return refused(404, 'USER_NOT_FOUND');
  if (user.id === caller.actorId) return refused(403, 'SELF_ACCOUNT_CHANGE');
  return user;
}

async function deliver(deps: AccountDeps, subject: string, password: PasswordInput) {
  if (password.method === 'temporary') {
    const set = await deps.directory.setTemporaryPassword(subject, password.value);
    if (!set.ok) return set.refusal === 'missing' ? refused(404, 'USER_NOT_FOUND') : POLICY;
    return 'set' as const;
  }
  const sent = await deps.directory.emailPasswordLink(subject);
  return sent.ok ? ('emailed' as const) : ('email_failed' as const);
}

/** The Lavin profile of a new local account, as the next sync would write it. */
async function saveProfile(
  deps: AccountDeps,
  caller: Caller,
  input: { body: NewUserBody; subject: string },
) {
  const { body, subject } = input;
  const tenantId = caller.access.tenantId;
  const identity: Identity = {
    tenant_id: tenantId,
    keycloak_sub: subject,
    username: body.username,
    display_name: `${body.first_name} ${body.last_name}`,
    email: body.email,
    locale: null,
    source: 'local',
    directory_groups: [],
    directory_active: true,
    identity_observed_at: new Date(),
    last_login_at: null,
  };
  await syncIdentity(deps.pool, identity, caller.correlationId);
  const { rows } = await deps.pool.query<{ id: string }>(
    'SELECT id FROM orgs.user_profile WHERE tenant_id = $1 AND keycloak_sub = $2',
    [tenantId, subject],
  );
  return rows[0]?.id ?? '';
}

export async function createLocalUser(
  deps: AccountDeps,
  caller: Caller,
  body: NewUserBody,
): Promise<{ id: string; password: Delivery } | Refusal> {
  if (body.password.method === 'email' && !body.email) return refused(422, 'EMAIL_REQUIRED');
  const tenantId = caller.access.tenantId;
  const password = body.password.method === 'temporary' ? body.password.value : null;
  const created = await deps.directory.createUser({
    username: body.username,
    firstName: body.first_name,
    lastName: body.last_name,
    email: body.email,
    tenantId,
    temporaryPassword: password,
  });
  if (!created.ok)
    return created.refusal === 'account_exists' ? refused(409, 'ACCOUNT_EXISTS') : POLICY;
  const subject = created.value;
  const id = await saveProfile(deps, caller, { body, subject });
  const entity = { type: 'user_profile', id } as const;
  const changes = { status: 'active', password_method: body.password.method };
  await record(deps, caller, { action: 'iam.user.create', entity, changes });
  const delivered = password ? 'set' : await deliver(deps, subject, body.password);
  return { id, password: typeof delivered === 'string' ? delivered : 'email_failed' };
}

export async function resetPassword(
  deps: AccountDeps,
  caller: Caller,
  input: { userId: string; password: PasswordInput },
): Promise<{ password: 'set' | 'emailed' } | Refusal> {
  const user = await target(deps, caller, input.userId);
  if ('kind' in user) return user;
  if (await isBreakGlass(deps.pool, caller.access.tenantId, user))
    return refused(409, 'BREAK_GLASS_FIXED');
  if (user.source !== 'local') return refused(409, 'NOT_LOCAL_ACCOUNT');
  if (input.password.method === 'email' && !user.email) return refused(422, 'EMAIL_REQUIRED');
  const delivered = await deliver(deps, user.keycloak_sub, input.password);
  if (delivered === 'email_failed') return refused(422, 'EMAIL_NOT_SENT');
  if (typeof delivered !== 'string') return delivered;
  const entity = { type: 'user_profile', id: user.id } as const;
  const changes = { password_method: input.password.method };
  await record(deps, caller, { action: 'iam.user.update', entity, changes });
  return { password: delivered };
}

async function keycloakStatus(deps: AccountDeps, user: Profile, status: 'active' | 'disabled') {
  // A subject Keycloak no longer knows has nothing to switch or sign out.
  if (user.source === 'local')
    await deps.directory.setEnabled(user.keycloak_sub, status === 'active');
  if (status === 'disabled') await deps.directory.endSessions(user.keycloak_sub);
}

export async function setAccountStatus(
  deps: AccountDeps,
  caller: Caller,
  input: { userId: string; status: 'active' | 'disabled' },
): Promise<{ status: 'active' | 'disabled' } | Refusal> {
  const user = await target(deps, caller, input.userId);
  if ('kind' in user) return user;
  const tenantId = caller.access.tenantId;
  if (await isBreakGlass(deps.pool, tenantId, user)) return refused(409, 'BREAK_GLASS_FIXED');
  await keycloakStatus(deps, user, input.status);
  await transaction(deps.pool, async (tx) => {
    const version = await setProfileStatus(tx, { tenantId, userId: user.id, status: input.status });
    if (version === null) return;
    const action = input.status === 'active' ? 'iam.user.enable' : 'iam.user.disable';
    const entity = { type: 'user_profile', id: user.id } as const;
    await auditIam(tx, caller, { action, entity, changes: { status: input.status } });
    await authzChanged(tx, caller, { type: 'user_profile', id: user.id, version });
  });
  return { status: input.status };
}

/** Ends every Keycloak session; the web app's sessions end through back-channel logout. */
export async function revokeSessions(deps: AccountDeps, caller: Caller, userId: string) {
  const user = await target(deps, caller, userId);
  if ('kind' in user) return user;
  await deps.directory.endSessions(user.keycloak_sub);
  const entity = { type: 'user_profile', id: user.id } as const;
  await record(deps, caller, { action: 'iam.session.revoke', entity, changes: {} });
  return null;
}
