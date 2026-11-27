// Thin Corteza REST client (ADR-001: the only way Lavin reaches Corteza). Base URL is the API root
// (`…/api` when Corteza also serves its web apps, the host root otherwise). Errors carry Corteza's
// message, never the token.
export interface CortezaField {
  name: string;
  kind: string;
  isMulti?: boolean;
  label?: string;
  options?: Record<string, unknown>;
}
export interface CortezaModule {
  moduleID: string;
  handle: string;
  name: string;
  fields: CortezaField[];
}
export interface CortezaRecord {
  recordID: string;
  moduleID: string;
  revision: number;
  values: { name: string; value: string }[];
  ownedBy?: string;
  createdAt: string;
  updatedAt?: string | null;
  deletedAt?: string | null;
}
export interface RecordUpdate {
  values: CortezaRecord['values'];
  ownedBy?: string | undefined;
  updatedAt?: string | null | undefined;
}
export interface RecordPage {
  set: CortezaRecord[];
  /** `total` is present when the request asked for it (`incTotal=true`). */
  filter: { nextPage?: string; total?: number };
}

export class CortezaError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type CortezaClient = ReturnType<typeof cortezaClient>;

type Token = () => string | Promise<string>;

async function request<T>(
  base: string,
  token: Token,
  call: { method: string; path: string; body?: unknown },
) {
  const response = await fetch(base + call.path, {
    method: call.method,
    headers: {
      authorization: 'Bearer ' + (await token()),
      ...(call.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(call.body === undefined ? {} : { body: JSON.stringify(call.body) }),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await response.json().catch(() => ({}))) as {
    response?: T;
    success?: T;
    error?: { message?: string };
  };
  // DELETE and other commands answer `{ success: … }` instead of `{ response: … }`.
  if (response.ok && !json.error && json.success !== undefined) return json.success;
  if (!response.ok || json.error || json.response === undefined) {
    const status = response.ok ? 400 : response.status;
    throw new CortezaError(status, json.error?.message ?? `Corteza HTTP ${response.status}`);
  }
  return json.response;
}

export function cortezaClient(options: { baseUrl: string; token: Token }) {
  const base = options.baseUrl.replace(/\/$/, '');
  const send = <T>(method: string, path: string, body?: unknown) =>
    request<T>(base, options.token, { method, path, body });
  const records = (ns: string, module: string) =>
    `/compose/namespace/${ns}/module/${module}/record/`;
  return {
    request: send,
    namespaces: (slug: string) =>
      send<{ set: { namespaceID: string; slug: string }[] }>(
        'GET',
        `/compose/namespace/?slug=${encodeURIComponent(slug)}`,
      ),
    modules: (ns: string) =>
      send<{ set: CortezaModule[] }>('GET', `/compose/namespace/${ns}/module/?limit=100`),
    createRecord: (ns: string, module: string, values: CortezaRecord['values']) =>
      send<CortezaRecord>('POST', records(ns, module), { values }),
    /** `updatedAt` makes Corteza refuse a stale write; `ownedBy` must be resent unchanged. */
    updateRecord: (ns: string, module: string, id: string, record: RecordUpdate) =>
      send<CortezaRecord>('POST', records(ns, module) + id, record),
    getRecord: (ns: string, module: string, id: string) =>
      send<CortezaRecord>('GET', records(ns, module) + id),
    deleteRecord: (ns: string, module: string, id: string) =>
      send<unknown>('DELETE', records(ns, module) + id),
    undeleteRecord: (ns: string, module: string, id: string) =>
      send<unknown>('POST', records(ns, module) + id + '/undelete'),
    search: (ns: string, module: string, params: Record<string, string>) =>
      send<RecordPage>('GET', records(ns, module) + '?' + new URLSearchParams(params).toString()),
  };
}
