// HTTP for the AT-12 scenario (T-333): the Lavin API and Keycloak as seen from inside the offline
// network. Answers keep their status; bodies are parsed JSON (or null). Nothing secret is logged.

export interface Answer<T = unknown> {
  status: number;
  body: T;
  etag: string | null;
}

function parse(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export async function send<T = unknown>(url: string, init: RequestInit = {}): Promise<Answer<T>> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(180_000) });
  const text = await response.text();
  return { status: response.status, body: parse(text) as T, etag: response.headers.get('etag') };
}

export function form(values: Record<string, string>): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(values),
  };
}

/** A caller of the Lavin API as one user; a fresh token per call (steps can outlast a token). */
export function apiAs(base: string, token: () => Promise<string>) {
  return async <T = unknown>(
    method: string,
    path: string,
    input: { body?: unknown; raw?: string; ifMatch?: string; contentType?: string } = {},
  ) => {
    const headers: Record<string, string> = { authorization: `Bearer ${await token()}` };
    const sent = input.raw !== undefined || input.body !== undefined;
    if (sent) headers['content-type'] = input.contentType ?? 'application/json';
    if (input.ifMatch) headers['if-match'] = input.ifMatch;
    // `raw` is sent as it is (a file upload); `body` as JSON.
    const body = input.raw ?? (input.body === undefined ? null : JSON.stringify(input.body));
    return send<T>(`${base}${path}`, { method, headers, body });
  };
}
export type Api = ReturnType<typeof apiAs>;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls `read` until it returns a value (not undefined), or fails after `seconds`. */
export async function waitFor<T>(
  what: string,
  read: () => Promise<T | undefined>,
  seconds = 120,
): Promise<T> {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    const value = await read();
    if (value !== undefined) return value;
    await pause(1000);
  }
  throw new Error(`timed out waiting for ${what}`);
}
