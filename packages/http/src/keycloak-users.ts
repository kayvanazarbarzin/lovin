// Local accounts in realm `lavin` (T-347): create, password (temporary or e-mailed link), enable or
// disable, end every session; and the realm's outgoing mail server, which Keycloak uses for those
// links. AD accounts live in the directory: callers only end their sessions here.
import type { AdminRequest } from './keycloak-identity.ts';

export interface NewLocalUser {
  username: string;
  firstName: string;
  lastName: string;
  email: string | null;
  tenantId: string;
  /** Must be changed at the first sign-in; null = no password yet. */
  temporaryPassword: string | null;
}

/** A refusal Keycloak gives for the caller's input; anything else throws. */
export type UserRefusal = 'account_exists' | 'password_policy' | 'missing' | 'email_not_sent';
export type UserResult<T = null> = { ok: true; value: T } | { ok: false; refusal: UserRefusal };

/** The realm's sender; null clears it (no e-mailed links). */
export interface MailSender {
  host: string;
  port: number;
  /**
   * true = implicit TLS; false = STARTTLS, which Keycloak requires (no plain-text fallback, unlike
   * the e-mail channel): a password link or the SMTP password never travels unencrypted.
   */
  secure: boolean;
  from: string;
  user: string;
  password: string;
}

const ok = <T>(value: T): UserResult<T> => ({ ok: true, value });
const refused = (refusal: UserRefusal): UserResult<never> => ({ ok: false, refusal });
const userPath = (id: string) => '/users/' + encodeURIComponent(id);

function fail(what: string, response: Response): never {
  throw new Error(`Keycloak ${what} failed (HTTP ${response.status})`);
}

async function createUser(request: AdminRequest, user: NewLocalUser): Promise<UserResult<string>> {
  const password = user.temporaryPassword;
  const response = await request('/users', {
    method: 'POST',
    body: {
      username: user.username,
      firstName: user.firstName,
      lastName: user.lastName,
      ...(user.email ? { email: user.email } : {}),
      enabled: true,
      attributes: { tenant_id: [user.tenantId] },
      ...(password
        ? { credentials: [{ type: 'password', value: password, temporary: true }] }
        : {}),
    },
  });
  if (response.status === 409) return refused('account_exists');
  // Keycloak rolls the user back when the password breaks the realm policy.
  if (response.status === 400) return refused('password_policy');
  if (response.status !== 201) fail('user create', response);
  const id = response.headers.get('location')?.split('/').pop();
  if (!id) throw new Error('Keycloak user create returned no id');
  return ok(decodeURIComponent(id));
}

async function setTemporaryPassword(request: AdminRequest, id: string, value: string) {
  const response = await request(userPath(id) + '/reset-password', {
    method: 'PUT',
    body: { type: 'password', value, temporary: true },
  });
  if (response.status === 404) return refused('missing');
  if (response.status === 400) return refused('password_policy');
  if (response.status !== 204) fail('password reset', response);
  return ok(null);
}

/** E-mails a link to set a new password (realm mail server, link valid for 12 hours). */
async function emailPasswordLink(request: AdminRequest, id: string) {
  const response = await request(userPath(id) + '/execute-actions-email?lifespan=43200', {
    method: 'PUT',
    body: ['UPDATE_PASSWORD'],
  });
  if (response.status === 404) return refused('missing');
  // 400: no e-mail address or a disabled account; 500: the mail server refused or is not set.
  if (response.status === 400 || response.status === 500) return refused('email_not_sent');
  if (response.status !== 204) fail('password e-mail', response);
  return ok(null);
}

/** Reads the whole representation first: a partial PUT may drop profile attributes. */
async function setEnabled(request: AdminRequest, id: string, enabled: boolean) {
  const current = await request(userPath(id), { method: 'GET' });
  if (current.status === 404) return refused('missing');
  if (current.status !== 200) fail('user read', current);
  const body = { ...((await current.json()) as Record<string, unknown>), enabled };
  const response = await request(userPath(id), { method: 'PUT', body });
  if (response.status !== 204) fail('user update', response);
  return ok(null);
}

/** Ends every session; Keycloak sends back-channel logout to the web app. */
async function endSessions(request: AdminRequest, id: string) {
  const response = await request(userPath(id) + '/logout', { method: 'POST' });
  if (response.status === 404) return refused('missing');
  if (response.status !== 204) fail('logout', response);
  return ok(null);
}

async function sessionCount(request: AdminRequest, id: string) {
  const response = await request(userPath(id) + '/sessions', { method: 'GET' });
  if (response.status !== 200) fail('session list', response);
  return ((await response.json()) as unknown[]).length;
}

async function applyMailSender(request: AdminRequest, sender: MailSender | null) {
  const smtpServer = sender
    ? {
        host: sender.host,
        port: String(sender.port),
        from: sender.from,
        auth: 'true',
        user: sender.user,
        password: sender.password,
        ssl: String(sender.secure),
        starttls: String(!sender.secure),
      }
    : {};
  const response = await request('', { method: 'PUT', body: { smtpServer } });
  if (response.status !== 204) fail('mail server update', response);
}

export function userOperations(request: AdminRequest) {
  return {
    createUser: (user: NewLocalUser) => createUser(request, user),
    setTemporaryPassword: (id: string, value: string) => setTemporaryPassword(request, id, value),
    emailPasswordLink: (id: string) => emailPasswordLink(request, id),
    setEnabled: (id: string, enabled: boolean) => setEnabled(request, id, enabled),
    endSessions: (id: string) => endSessions(request, id),
    sessionCount: (id: string) => sessionCount(request, id),
    applyMailSender: (sender: MailSender | null) => applyMailSender(request, sender),
  };
}
