// A stand-in Lavin on the host for the sample's tests (T-549). The issuer answers Keycloak's token
// endpoint for the plugin's own client only (private_key_jwt, checked against the public key the
// installer recorded); the API serves the real JWKS of the tenant's context and event keys and one
// case, each only with a token it issued. It logs every request, so a test can see what the plugin
// asked for; the log and `/health` answer without a token (test plumbing, not Lavin behaviour).
import { createPublicKey, randomBytes, verify } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

export interface StandInOptions {
  apiPort: number;
  issuerPort: number;
  clientId: string;
  clientJwk: { crv: string; kty: string; x: string; y: string; kid: string };
  /** The issuer URL as the plugin knows it (the assertion's audience). */
  issuer: string;
  jwks: () => Promise<unknown>;
  cases: Record<string, object>;
}

export interface LoggedRequest {
  server: 'api' | 'issuer';
  method: string;
  path: string;
  authorized: boolean;
}

const REALM = '/realms/lavin';
const json = (reply: ServerResponse, status: number, body: unknown) => {
  reply.writeHead(status, { 'content-type': 'application/json', 'x-stand-in': 'lavin' });
  reply.end(JSON.stringify(body));
};

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

/** The plugin's client assertion: ES256 by its recorded key, for this client and this issuer. */
function assertionValid(assertion: string, options: StandInOptions) {
  const [head, body, signature] = assertion.split('.');
  if (!head || !body || !signature) return false;
  const { kty, crv, x, y } = options.clientJwk;
  const key = createPublicKey({ key: { kty, crv, x, y }, format: 'jwk' });
  const data = Buffer.from(`${head}.${body}`);
  const signed = Buffer.from(signature, 'base64url');
  if (!verify('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, signed)) return false;
  const header = decode(head);
  const claims = decode(body);
  const now = Date.now() / 1000;
  return (
    header.alg === 'ES256' &&
    header.kid === options.clientJwk.kid &&
    claims.iss === options.clientId &&
    claims.sub === options.clientId &&
    claims.aud === options.issuer &&
    typeof claims.jti === 'string' &&
    claims.exp > now &&
    claims.exp < now + 120
  );
}

function issuerRoutes(options: StandInOptions, tokens: Set<string>) {
  return async (request: IncomingMessage, reply: ServerResponse) => {
    const path = new URL(request.url ?? '/', 'http://stand-in').pathname;
    if (request.method === 'GET' && path === `${REALM}/.well-known/openid-configuration`)
      return json(reply, 200, {
        issuer: options.issuer,
        token_endpoint: `${options.issuer}/token`,
      });
    if (request.method !== 'POST' || path !== `${REALM}/protocol/openid-connect/token`)
      return json(reply, 404, { error: 'not_found' });
    const form = new URLSearchParams(await readBody(request));
    const ok =
      form.get('grant_type') === 'client_credentials' &&
      form.get('client_id') === options.clientId &&
      form.get('client_assertion_type') ===
        'urn:ietf:params:oauth:client-assertion-type:jwt-bearer' &&
      assertionValid(form.get('client_assertion') ?? '', options);
    if (!ok) return json(reply, 401, { error: 'invalid_client' });
    const token = randomBytes(24).toString('base64url');
    tokens.add(token);
    json(reply, 200, { access_token: token, token_type: 'Bearer', expires_in: 300 });
  };
}

function apiRoutes(options: StandInOptions, tokens: Set<string>, log: LoggedRequest[]) {
  return async (request: IncomingMessage, reply: ServerResponse, authorized: boolean) => {
    const path = new URL(request.url ?? '/', 'http://stand-in').pathname;
    if (path === '/health') return json(reply, 200, { stand_in: true });
    if (path === '/test/requests') return json(reply, 200, log);
    if (!authorized) return json(reply, 401, { code: 'UNAUTHENTICATED' });
    if (path === '/api/v1/plugins/context-keys') return json(reply, 200, await options.jwks());
    const found = /^\/api\/v1\/cases\/([0-9a-f-]{36})$/.exec(path);
    const item = found?.[1] ? options.cases[found[1]] : undefined;
    return item ? json(reply, 200, item) : json(reply, 404, { code: 'NOT_FOUND' });
  };
}

function listen(server: Server, port: number) {
  return new Promise<void>((done, fail) => {
    server.once('error', fail);
    // Every interface: the plugin's proxy reaches the host through host.docker.internal.
    server.listen(port, '0.0.0.0', () => done());
  });
}

export async function startStandIn(options: StandInOptions) {
  const tokens = new Set<string>();
  const log: LoggedRequest[] = [];
  const issuer = issuerRoutes(options, tokens);
  const api = apiRoutes(options, tokens, log);
  const bearer = (request: IncomingMessage) =>
    tokens.has((request.headers.authorization ?? '').replace(/^Bearer /, ''));
  const record = (server: LoggedRequest['server'], request: IncomingMessage) => {
    const entry = { server, method: request.method ?? '', path: request.url ?? '' };
    if (entry.path !== '/test/requests') log.push({ ...entry, authorized: bearer(request) });
  };
  const servers = [
    createServer((request, reply) => {
      record('issuer', request);
      issuer(request, reply).catch(() => json(reply, 500, { error: 'stand_in' }));
    }),
    createServer((request, reply) => {
      record('api', request);
      api(request, reply, bearer(request)).catch(() => json(reply, 500, { error: 'stand_in' }));
    }),
  ] as const;
  await listen(servers[0], options.issuerPort);
  await listen(servers[1], options.apiPort);
  return {
    stop: () => Promise.all(servers.map((server) => new Promise((done) => server.close(done)))),
  };
}
