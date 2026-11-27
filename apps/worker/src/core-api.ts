// Calls from BPM service tasks to the Core API (ADR-002 §7): every call carries the service token,
// so authorization, scope and audit apply as for any other client. Errors name method, path and
// status only (no response body: it may hold personal data).
export interface CoreRequest {
  method: 'GET' | 'POST' | 'PATCH';
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
}

export type CoreApi = <T>(request: CoreRequest) => Promise<T>;

export function coreApi(options: { baseUrl: string; token: () => Promise<string> }): CoreApi {
  const base = options.baseUrl.replace(/\/$/, '') + '/api/v1';
  return async <T>(request: CoreRequest) => {
    const response = await fetch(base + request.path, {
      method: request.method,
      headers: {
        authorization: `Bearer ${await options.token()}`,
        ...(request.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...request.headers,
      },
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok)
      throw new Error(`Core API ${request.method} ${request.path} → ${response.status}`);
    const text = await response.text();
    return (text ? JSON.parse(text) : {}) as T;
  };
}
