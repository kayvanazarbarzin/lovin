// Flowable REST client (ADR-002 §2): the only path from Lavin to the engine. Basic auth with the
// engine's REST user; failures carry Flowable's message, never credentials.
export interface FlowableTask {
  id: string;
  name: string;
  taskDefinitionKey: string;
  processInstanceId: string;
}

export class FlowableError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type FlowableClient = ReturnType<typeof flowableClient>;

export interface Connection {
  base: string;
  authorization: string;
}

export async function call<T>(
  connection: Connection,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(connection.base + path, {
    ...init,
    headers: { authorization: connection.authorization, ...init.headers },
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  const body = (text ? JSON.parse(text) : {}) as T & { message?: string; exception?: string };
  if (!response.ok) {
    const detail = `${body.message ?? 'Flowable error'}: ${body.exception ?? ''}`.trim();
    throw new FlowableError(response.status, detail);
  }
  return body;
}

export const variablesOf = (variables: Record<string, unknown>) =>
  Object.entries(variables).map(([name, value]) => ({ name, value }));

export const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

type Send = <T>(path: string, init?: RequestInit) => Promise<T>;

export type DefinitionKind = 'bpmn' | 'dmn';
const EXTENSION: Record<DefinitionKind, string> = { bpmn: 'bpmn20.xml', dmn: 'dmn' };
/** BPMN goes to the process repository, DMN to the DMN engine's own REST API. */
const ENDPOINT: Record<DefinitionKind, string> = {
  bpmn: '/repository/deployments',
  dmn: '/dmn-repository/deployments',
};
type Senders = Record<DefinitionKind, Send>;

async function deployResource(
  senders: Senders,
  resource: { name: string; xml: string; tenantId?: string; kind?: DefinitionKind },
) {
  const kind = resource.kind ?? 'bpmn';
  const form = new FormData();
  form.append(
    'file',
    new Blob([resource.xml], { type: 'text/xml' }),
    `${resource.name}.${EXTENSION[kind]}`,
  );
  if (resource.tenantId) form.append('tenantId', resource.tenantId);
  return senders[kind]<{ id: string }>(ENDPOINT[kind], { method: 'POST', body: form });
}

async function deployVersion(
  senders: Senders,
  input: { id: string; xml: string; tenantId: string; kind?: DefinitionKind },
) {
  const kind = input.kind ?? 'bpmn';
  const name = `lavin-definition-${input.id}`;
  // The DMN API keeps the file extension in the deployment name; the process API drops it.
  const deployed = kind === 'dmn' ? `${name}.${EXTENSION.dmn}` : name;
  const query = new URLSearchParams({ name: deployed, tenantId: input.tenantId });
  const { data } = await senders[kind]<{ data: { id: string }[] }>(`${ENDPOINT[kind]}?${query}`);
  return data[0] ?? deployResource(senders, { ...input, name });
}

/** Starts once per business key: an instance that already exists is returned instead. */
async function startOnce(
  send: Send,
  input: {
    key: string;
    variables: Record<string, unknown>;
    businessKey?: string;
    tenantId?: string;
  },
) {
  const { key, businessKey } = input;
  if (businessKey) {
    const query =
      '?' +
      new URLSearchParams({
        processDefinitionKey: key,
        businessKey,
        ...(input.tenantId ? { tenantId: input.tenantId } : { withoutTenantId: 'true' }),
      });
    const existing = await send<{ data: { id: string }[] }>('/runtime/process-instances' + query);
    if (existing.data[0]) return existing.data[0];
  }
  const body = {
    processDefinitionKey: key,
    variables: variablesOf(input.variables),
    ...(input.tenantId ? { tenantId: input.tenantId } : {}),
    ...(businessKey ? { businessKey } : {}),
  };
  return send<{ id: string }>('/runtime/process-instances', json('POST', body));
}

interface TimerJob {
  id: string;
  dueDate: string;
  createTime: string;
}

const listOf = async <T>(send: Send, path: string) => (await send<{ data: T[] }>(path)).data;
const endEventsOf = (id: string) =>
  `/history/historic-activity-instances?processInstanceId=${encodeURIComponent(id)}&activityType=endEvent`;
const byInstance = (path: string, id: string) =>
  `${path}?processInstanceId=${encodeURIComponent(id)}`;

/** Ends a running instance; one that already ended is left alone (404 → false). */
async function cancelInstance(send: Send, processInstanceId: string, reason: string) {
  const path = `/runtime/process-instances/${encodeURIComponent(processInstanceId)}?deleteReason=${encodeURIComponent(reason)}`;
  try {
    await send<unknown>(path, { method: 'DELETE' });
    return true;
  } catch (error) {
    if (error instanceof FlowableError && error.status === 404) return false;
    throw error;
  }
}

function connect(options: { baseUrl: string; username: string; password: string }) {
  const root = options.baseUrl.replace(/\/$/, '');
  const authorization =
    'Basic ' + Buffer.from(`${options.username}:${options.password}`).toString('base64');
  const process: Connection = { base: root + '/service', authorization };
  const dmn: Connection = { base: root + '/dmn-api', authorization };
  return {
    bpmn: <T>(path: string, init?: RequestInit) => call<T>(process, path, init),
    dmn: <T>(path: string, init?: RequestInit) => call<T>(dmn, path, init),
  } satisfies Senders;
}

const typedVariables = (variables: Record<string, unknown>, types: Record<string, string>) =>
  variablesOf(variables).map((item) =>
    types[item.name] ? { ...item, type: types[item.name] } : item,
  );

const completeTask = (send: Send, taskId: string, variables: unknown[]) =>
  send<unknown>(
    `/runtime/tasks/${encodeURIComponent(taskId)}`,
    json('POST', { action: 'complete', variables }),
  );

export function flowableClient(options: { baseUrl: string; username: string; password: string }) {
  const routes = connect(options);
  const send = routes.bpmn;
  return {
    /** The engine's version, e.g. `7.1.0` (system status page, T-351). */
    engineVersion: async () => (await send<{ version: string }>('/management/engine')).version,
    /** Deploys one BPMN or DMN file; Flowable validates it against the XSD. */
    deploy: (name: string, xml: string, kind?: DefinitionKind) =>
      deployResource(routes, { name, xml, ...(kind ? { kind } : {}) }),
    deployVersion: (input: { id: string; xml: string; tenantId: string; kind?: DefinitionKind }) =>
      deployVersion(routes, input),
    startInTenant: (
      tenantId: string,
      key: string,
      variables: Record<string, unknown> = {},
      businessKey?: string,
    ) => startOnce(send, { tenantId, key, variables, ...(businessKey ? { businessKey } : {}) }),
    processVariable: (id: string, name: string) =>
      send<{ value: unknown }>(
        `/runtime/process-instances/${encodeURIComponent(id)}/variables/${encodeURIComponent(name)}`,
      ),
    /** Pending timers of an instance (SLA due dates; times are the engine's clock). */
    timers: (processInstanceId: string) =>
      listOf<TimerJob>(send, byInstance('/management/timer-jobs', processInstanceId)),
    start: (key: string, variables: Record<string, unknown> = {}, businessKey?: string) =>
      startOnce(send, { key, variables, ...(businessKey ? { businessKey } : {}) }),
    /** End events an instance reached (history), e.g. `['accepted']`. */
    endEvents: async (processInstanceId: string) =>
      (await listOf<{ activityId: string }>(send, endEventsOf(processInstanceId))).map(
        (row) => row.activityId,
      ),
    tasks: (processInstanceId: string) =>
      listOf<FlowableTask>(send, byInstance('/runtime/tasks', processInstanceId)),
    cancel: (processInstanceId: string, reason: string) =>
      cancelInstance(send, processInstanceId, reason),
    /** `types` names a REST variable type per variable (`long`, `localDate`, …); else inferred. */
    complete: (
      taskId: string,
      variables: Record<string, unknown> = {},
      types: Record<string, string> = {},
    ) => completeTask(send, taskId, typedVariables(variables, types)),
  };
}
