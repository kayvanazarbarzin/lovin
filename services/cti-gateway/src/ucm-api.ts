// Grandstream UCM HTTPS API (IPPBX HTTPS API guide, T-530): JSON `{"request": {...}}` POSTed to
// `https://<host>:<port>/api` (8089 by default). Login is `challenge`, then `login` with
// md5(challenge + password) — the UCM's protocol, not a choice here — which answers a session
// cookie that every later request carries in its body. A `status` other than 0 is an error code.
// Errors name the action and the status only, never a credential.
import { createHash } from 'node:crypto';
import { z } from 'zod';

export interface UcmEndpoint {
  host: string;
  port: number;
  /** The UCM serves its API over HTTPS only; false is for the test stand-in. Default true. */
  tls?: boolean | undefined;
  username: string;
  secret: string;
}

export class UcmApiError extends Error {
  readonly status: number;
  constructor(action: string, status: number) {
    super(`UCM ${action} failed: status ${status}`);
    this.name = 'UcmApiError';
    this.status = status;
  }
}

const TIMEOUT_MS = 10_000;
/** Need authentication, cookie error, session timed out: one new login is tried. */
const RELOGIN = new Set([-5, -6, -8]);

const answerSchema = z.object({
  status: z.coerce.number(),
  response: z.record(z.string(), z.unknown()).optional(),
});
const challengeSchema = z.object({ challenge: z.string().min(1) });
const cookieSchema = z.object({ cookie: z.string().min(1) });

type Fields = Record<string, unknown>;

/** `https://host:port/api` or `wss://host:port/websockify`; plain http/ws only without TLS. */
export function ucmUrl(endpoint: Pick<UcmEndpoint, 'host' | 'port' | 'tls'>, path: 'api' | 'ws') {
  const host = endpoint.host.includes(':') ? `[${endpoint.host}]` : endpoint.host;
  const scheme = path === 'api' ? 'http' : 'ws';
  const secure = (endpoint.tls ?? true) ? 's' : '';
  return `${scheme}${secure}://${host}:${endpoint.port}/${path === 'api' ? 'api' : 'websockify'}`;
}

function deadline(signal: AbortSignal | undefined) {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function post(endpoint: UcmEndpoint, request: Fields, signal?: AbortSignal) {
  const action = String(request['action']);
  const response = await fetch(ucmUrl(endpoint, 'api'), {
    method: 'POST',
    headers: { 'content-type': 'application/json;charset=UTF-8' },
    body: JSON.stringify({ request }),
    redirect: 'error',
    signal: deadline(signal),
  });
  if (!response.ok) throw new Error(`UCM ${action} failed: HTTP ${response.status}`);
  const answer = answerSchema.parse(await response.json());
  if (answer.status !== 0) throw new UcmApiError(action, answer.status);
  return answer.response ?? {};
}

export async function ucmLogin(endpoint: UcmEndpoint, signal?: AbortSignal) {
  const challengeRequest = { action: 'challenge', user: endpoint.username, version: '1.0' };
  const { challenge } = challengeSchema.parse(await post(endpoint, challengeRequest, signal));
  const token = createHash('md5')
    .update(challenge + endpoint.secret)
    .digest('hex');
  const loginRequest = { action: 'login', user: endpoint.username, token };
  return cookieSchema.parse(await post(endpoint, loginRequest, signal)).cookie;
}

export interface UcmSession {
  /** The session cookie, logging in first when there is none. */
  cookie(): Promise<string>;
  call(action: string, fields?: Fields): Promise<Fields>;
  close(): Promise<void>;
}

/** One API session: logs in on first use and once more when the UCM says the cookie is gone. */
export function ucmSession(endpoint: UcmEndpoint, signal?: AbortSignal): UcmSession {
  let cookie: Promise<string> | undefined;
  const current = () =>
    (cookie ??= ucmLogin(endpoint, signal).catch((error: unknown) => {
      cookie = undefined;
      throw error;
    }));
  const send = async (action: string, fields: Fields) =>
    post(endpoint, { action, ...fields, cookie: await current() }, signal);
  return {
    cookie: current,
    async call(action, fields = {}) {
      try {
        return await send(action, fields);
      } catch (error) {
        if (!(error instanceof UcmApiError) || !RELOGIN.has(error.status)) throw error;
        cookie = undefined;
        return send(action, fields);
      }
    },
    async close() {
      const open = await cookie?.catch(() => null);
      cookie = undefined;
      if (open) await post(endpoint, { action: 'logout', cookie: open }).catch(() => undefined);
    },
  };
}

/** A short session for one action (call control on the control account, connection tests). */
export async function ucmOnce(endpoint: UcmEndpoint, action: string, fields: Fields = {}) {
  const session = ucmSession(endpoint);
  try {
    return await session.call(action, fields);
  } finally {
    await session.close();
  }
}
