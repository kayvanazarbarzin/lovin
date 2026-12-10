'use server';
// BFF actions of local accounts (T-347): create, password, enable/disable, end sessions. The API
// checks the grant, the target and Keycloak; these only shape the input. A password passes through
// to the API and is never kept or logged here.
import { revalidatePath } from 'next/cache';
import type { Delivery, Done, NewUser, PasswordChoice } from '../../../../features/users/model.ts';
import { callApi, post, UUID } from '../../../../lib/api-call.ts';

const invalid = { ok: false, code: 'VALIDATION_FAILED' } as const;
const USERNAME = /^[a-z0-9][a-z0-9._-]{2,63}$/u;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}$/u;

const text = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;

function validPassword(password: PasswordChoice): boolean {
  if (password?.method === 'email') return true;
  return (
    password?.method === 'temporary' &&
    typeof password.value === 'string' &&
    password.value.length >= 12 &&
    password.value.length <= 128
  );
}

const passwordBody = (password: PasswordChoice) =>
  password.method === 'email'
    ? { method: 'email' }
    : { method: 'temporary', value: password.value };

const done = <T>(outcome: { ok: true; value: T } | { ok: false; code: string }): Done<T> =>
  outcome.ok ? { ok: true, value: outcome.value } : { ok: false, code: outcome.code };

export async function createUser(user: NewUser): Promise<Done<{ id: string; password: Delivery }>> {
  const username = typeof user?.username === 'string' ? user.username.trim().toLowerCase() : '';
  const email = typeof user?.email === 'string' && user.email.trim() ? user.email.trim() : null;
  if (!USERNAME.test(username) || !text(user.first_name, 100) || !text(user.last_name, 100))
    return invalid;
  if ((email !== null && !EMAIL.test(email)) || !validPassword(user.password)) return invalid;
  const outcome = await callApi<{ id: string; password: Delivery }>(
    '/admin/users',
    post({
      username,
      first_name: user.first_name.trim(),
      last_name: user.last_name.trim(),
      email,
      password: passwordBody(user.password),
    }),
  );
  if (outcome.ok) revalidatePath('/admin/users');
  return done(outcome);
}

export async function resetPassword(
  userId: string,
  password: PasswordChoice,
): Promise<Done<{ password: Delivery }>> {
  if (!UUID.test(userId) || !validPassword(password)) return invalid;
  return done(
    await callApi<{ password: Delivery }>(
      `/admin/users/${userId}/password`,
      post(passwordBody(password)),
    ),
  );
}

export async function setAccountStatus(
  userId: string,
  status: 'active' | 'disabled',
): Promise<Done<{ status: 'active' | 'disabled' }>> {
  if (!UUID.test(userId) || (status !== 'active' && status !== 'disabled')) return invalid;
  const outcome = await callApi<{ status: 'active' | 'disabled' }>(
    `/admin/users/${userId}/status`,
    { ...post({ status }), method: 'PUT' },
  );
  if (outcome.ok) revalidatePath(`/admin/users/${userId}`);
  return done(outcome);
}

export async function revokeSessions(userId: string): Promise<Done<null>> {
  if (!UUID.test(userId)) return invalid;
  const outcome = await callApi<unknown>(`/admin/users/${userId}/sessions/revoke`, post());
  return outcome.ok ? { ok: true, value: null } : { ok: false, code: outcome.code };
}
