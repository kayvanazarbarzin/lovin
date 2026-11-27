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

interface Connection {
  base: string;
  authorization: string;
}

async function call<T>(connection: Connection, path: string, init: RequestInit = {}): Promise<T> {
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

const variablesOf = (variables: Record<string, unknown>) =>
  Object.entries(variables).map(([name, value]) => ({ name, value }));

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

type Send = <T>(path: string, init?: RequestInit) => Promise<T>;

/** Starts once per business key: an instance that already exists is returned instead. */
async function startOnce(
  send: Send,
  input: { key: string; variables: Record<string, unknown>; businessKey?: string },
) {
  const { key, businessKey } = input;
  if (businessKey) {
    const query = `?processDefinitionKey=${encodeURIComponent(key)}&businessKey=${encodeURIComponent(businessKey)}`;
    const existing = await send<{ data: { id: string }[] }>('/runtime/process-instances' + query);
    if (existing.data[0]) return existing.data[0];
  }
  const body = {
    processDefinitionKey: key,
    variables: variablesOf(input.variables),
    ...(businessKey ? { businessKey } : {}),
  };
  return send<{ id: string }>('/runtime/process-instances', json('POST', body));
}

export function flowableClient(options: { baseUrl: string; username: string; password: string }) {
  const connection: Connection = {
    base: options.baseUrl.replace(/\/$/, '') + '/service',
    authorization:
      'Basic ' + Buffer.from(`${options.username}:${options.password}`).toString('base64'),
  };
  const send = <T>(path: string, init?: RequestInit) => call<T>(connection, path, init);
  return {
    /** Deploys one BPMN file; Flowable validates it against the BPMN XSD. */
    async deploy(name: string, xml: string) {
      const form = new FormData();
      form.append('file', new Blob([xml], { type: 'text/xml' }), `${name}.bpmn20.xml`);
      return send<{ id: string }>('/repository/deployments', { method: 'POST', body: form });
    },
    start: (key: string, variables: Record<string, unknown> = {}, businessKey?: string) =>
      startOnce(send, { key, variables, ...(businessKey ? { businessKey } : {}) }),
    tasks: async (processInstanceId: string) =>
      (
        await send<{ data: FlowableTask[] }>(
          `/runtime/tasks?processInstanceId=${encodeURIComponent(processInstanceId)}`,
        )
      ).data,
    complete: (taskId: string, variables: Record<string, unknown> = {}) =>
      send<unknown>(
        `/runtime/tasks/${encodeURIComponent(taskId)}`,
        json('POST', {
          action: 'complete',
          variables: variablesOf(variables),
        }),
      ),
  };
}
