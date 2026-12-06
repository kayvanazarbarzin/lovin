// JSON calls to the Lavin API for server actions: the session's token goes along, the API decides,
// and the caller gets the API's value or its problem code (never a token or error text).
import { apiFetch, currentSession } from './session.ts';

export type Outcome<T> = { ok: true; value: T } | { ok: false; status: number; code: string };

export async function callApi<T>(path: string, init: RequestInit = {}): Promise<Outcome<T>> {
  const session = await currentSession();
  if (!session) return { ok: false, status: 401, code: 'AUTHZ_DENIED' };
  const response = await apiFetch(session, path, init);
  const body: unknown = await response.json().catch(() => ({}));
  if (response.ok) return { ok: true, value: body as T };
  const code = (body as { code?: unknown }).code;
  return { ok: false, status: response.status, code: typeof code === 'string' ? code : 'ERROR' };
}

/** POST with a JSON body; without `body` nothing is sent (the API refuses an empty JSON body). */
export function post(body?: unknown): RequestInit {
  if (body === undefined) return { method: 'POST' };
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
