// A programmable SMS panel for tests of admin-defined panels (T-531): it records every request and
// answers per `METHOD /path` with what the test set (a fixed answer or a function of the request);
// other routes get 404. Tests point a preset's URLs at `url` and allow `host` as an internal host.
import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface PanelRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: IncomingHttpHeaders;
  body: string;
}

export interface PanelAnswer {
  status?: number;
  json?: unknown;
  /** A raw body (XML answers, T-509); wins over `json`. */
  text?: string;
  headers?: Record<string, string>;
}

type Route = PanelAnswer | ((request: PanelRequest) => PanelAnswer);

export interface SmsPanelStandIn {
  /** `http://127.0.0.1:<port>`. */
  url: string;
  /** `127.0.0.1:<port>`, for LAVIN_INTERNAL_HOSTS. */
  host: string;
  requests: PanelRequest[];
  on: (route: string, answer: Route) => void;
  close: () => Promise<void>;
}

async function textOf(request: IncomingMessage) {
  let text = '';
  for await (const chunk of request) text += (chunk as Buffer).toString();
  return text;
}

export async function startSmsPanel(): Promise<SmsPanelStandIn> {
  const routes = new Map<string, Route>();
  const requests: PanelRequest[] = [];
  const server = createServer((request, response) => {
    void textOf(request).then((body) => {
      const url = new URL(request.url ?? '/', 'http://panel');
      const seen = {
        method: request.method ?? 'GET',
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        headers: request.headers,
        body,
      };
      requests.push(seen);
      const route = routes.get(`${seen.method} ${seen.path}`);
      const answer = typeof route === 'function' ? route(seen) : (route ?? { status: 404 });
      response.writeHead(answer.status ?? 200, {
        'content-type': 'application/json',
        ...answer.headers,
      });
      response.end(answer.text ?? (answer.json === undefined ? '' : JSON.stringify(answer.json)));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    host: `127.0.0.1:${port}`,
    requests,
    on: (route, answer) => {
      routes.set(route, answer);
    },
    close: () => new Promise((done) => server.close(() => done())),
  };
}
