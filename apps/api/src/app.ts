// Fastify app: Zod type provider, correlation id, problem+json, default-deny auth under /api/v1,
// OpenAPI generated from the route schemas. Dependencies are injected so tests use real ones.
import { randomUUID } from 'node:crypto';
import swagger from '@fastify/swagger';
import { operation, recordHttpRequest } from '@lavin/observability';
import { hasPermission, type Access } from '@lavin/authz';
import { redactLogObject, redactUrl, type FeatureKey } from '@lavin/settings';
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type RouteOptions,
} from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type FastifyPluginAsyncZod,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { bearerToken, type Principal, type VerifyToken } from './auth.ts';
import { auditDenial } from './deny.ts';
import { healthRoutes, type ReadinessCheck } from './health.ts';
import { meRoutes, type ResolveLocale, type ResolveWeekStart } from './me.ts';
import { auditRoutes, type AuditStore } from './modules/audit/index.ts';
import { registerProblemHandlers, sendProblem } from './problem.ts';

export const API_PREFIX = '/api/v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `true`: info level to stdout. Tests pass a stream to inspect what is logged. */
export type LoggerSettings = true | { level?: string; stream?: NodeJS.WritableStream };

/** `public`, `authenticated`, or a permission key from docs/security/permission-matrix.csv. */
export type RoutePermission = 'public' | 'authenticated' | `${string}.${string}.${string}`;

declare module 'fastify' {
  interface FastifyRequest {
    principal?: Principal;
    /** Authenticated caller's effective access, including the identity returned by /me. */
    access?: Access;
  }
  interface FastifyContextConfig {
    permission?: RoutePermission;
    /** Another permission that also passes the guard; the handler then decides by the record. */
    orPermission?: RoutePermission;
    /** P1/P2 feature flag (T-501): while off for the caller's tenant the route answers 404. */
    feature?: FeatureKey;
    /** The one service client this route is for (T-560): only it may call the route, and it may
     * call no route that is not for it, whatever its role grants. */
    client?: string;
  }
}

export interface AppOptions {
  verifyToken: VerifyToken;
  authorizer: { access(principal: Principal, correlationId: string): Promise<Access> };
  audit: AuditStore;
  readiness: Record<string, ReadinessCheck>;
  issuer: string;
  logger?: LoggerSettings;
  /** Feature routes, registered under /api/v1 behind authentication and the permission guard. */
  modules?: FastifyPluginAsyncZod[];
  /** UI language returned by GET /me (T-342: user choice → tenant `org.locale` → fa). */
  resolveLocale?: ResolveLocale;
  /** First day of the week returned by GET /me (T-348: tenant `org.week_start` → saturday). */
  resolveWeekStart?: ResolveWeekStart;
  /** Proxy addresses/CIDRs whose X-Forwarded-For sets `request.ip`; default none. */
  trustedProxies?: string[];
  /** Reads feature flags; without it every flagged route stays off (default deny). */
  features?: { enabled(tenantId: string, key: FeatureKey): Promise<boolean> };
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ? loggerOptions(options.logger) : false,
    // SSE connections never go idle; close them on shutdown instead of hanging (SIGTERM).
    forceCloseConnections: true,
    trustProxy: options.trustedProxies ?? false,
    // request.id is the correlation id (logged as reqId); taken from a valid X-Correlation-ID.
    requestIdHeader: false,
    genReqId: (request) => {
      const incoming = request.headers['x-correlation-id'];
      return typeof incoming === 'string' && UUID.test(incoming) ? incoming : randomUUID();
    },
  }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  const confined = new Set<string>();
  app.addHook('onRoute', (route) => checkRoute(route, confined));
  app.addHook('onRequest', traceRequest);
  registerProblemHandlers(app);
  await app.register(swagger, openApiOptions(options.issuer));
  await app.register(healthRoutes(options.readiness));
  await app.register(
    async (api) => {
      api.addHook('onRequest', guard(options, confined));
      await api.register(meRoutes(options));
      await api.register(auditRoutes(options.audit));
      for (const module of options.modules ?? []) await api.register(module);
      api.get(
        '/openapi.json',
        { config: { permission: 'authenticated' }, schema: { hide: true } },
        () => app.swagger(),
      );
    },
    { prefix: API_PREFIX },
  );
  return app;
}

/** Collects the clients routes are reserved for into `confined`. */
function checkRoute(route: RouteOptions, confined: Set<string>) {
  if (route.config?.client) confined.add(route.config.client);
  // Default deny starts here: a route that does not say who may call it does not start.
  if (!route.config?.permission) throw new Error(`${route.method} ${route.url}: no permission`);
  // A flag is read per tenant, which a public route does not know.
  if (route.config.feature && route.config.permission === 'public') {
    throw new Error(`${route.method} ${route.url}: a public route cannot have a feature flag`);
  }
}

/** Authentication, then the route's permission (ADR-003 §Authorization 5, endpoint guard). */
function guard({ verifyToken, authorizer, audit, features }: AppOptions, confined: Set<string>) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const permission = request.routeOptions.config.permission;
    if (permission === 'public') return;
    const token = bearerToken(request.headers.authorization);
    const result = token ? await verifyToken(token) : ({ ok: false, reason: 'invalid' } as const);
    if (!result.ok && result.reason === 'unavailable') {
      return sendProblem(request, reply, { status: 503, code: 'AUTHN_UNAVAILABLE' });
    }
    if (!result.ok) {
      reply.header('www-authenticate', 'Bearer');
      const detail = 'A valid bearer access token is required';
      return sendProblem(request, reply, { status: 401, code: 'AUTHN_REQUIRED', detail });
    }
    request.principal = result.principal;
    const feature = request.routeOptions.config.feature;
    if (feature && !(await features?.enabled(result.principal.tenantId, feature))) {
      return sendProblem(request, reply, { status: 404, code: 'FEATURE_DISABLED' });
    }
    request.access = await authorizer.access(result.principal, request.id);
    if (mayCall(request, confined)) return;
    await auditDenial(audit, request, permission ?? 'undeclared');
    return sendProblem(request, reply, { status: 403, code: 'AUTHZ_DENIED' });
  };
}

/** The route's client rule (`config.client`), then its permission. */
function mayCall(request: FastifyRequest, confined: Set<string>): boolean {
  const { permission, orPermission, client: routeClient } = request.routeOptions.config;
  const principal = request.principal as Principal;
  const client = principal.kind === 'service' ? principal.clientId : undefined;
  if (routeClient ? client !== routeClient : client !== undefined && confined.has(client)) {
    return false;
  }
  if (permission === 'authenticated') return true;
  const access = request.access as Access;
  return [permission, orPermission].some((one) => !!one && hasPermission(access, one));
}

/** Correlation id back to the caller; the request span continues the caller's W3C trace. */
function traceRequest(request: FastifyRequest, reply: FastifyReply, done: () => void) {
  reply.header('x-correlation-id', request.id);
  const incoming = request.headers.traceparent;
  const traceparent = typeof incoming === 'string' ? incoming : undefined;
  const measurement = operation('api.request', request.id, traceparent);
  const started = performance.now();
  reply.raw.once('close', () => {
    const finished = reply.raw.writableFinished;
    measurement.end(!finished || reply.statusCode >= 500);
    recordHttpRequest({
      method: request.method,
      route: request.routeOptions.url ?? 'unmatched',
      // 499: the client went away before the answer (not a server error).
      status: finished ? reply.statusCode : 499,
      seconds: (performance.now() - started) / 1000,
    });
  });
  measurement.run(done);
}

/** Log lines pass the redactor; request URLs lose secret-like query values. */
function loggerOptions(settings: LoggerSettings) {
  const custom = settings === true ? {} : settings;
  return {
    level: custom.level ?? 'info',
    ...(custom.stream ? { stream: custom.stream } : {}),
    formatters: { log: redactLogObject },
    serializers: {
      req: (request: FastifyRequest) => ({
        method: request.method,
        url: redactUrl(request.url),
        host: request.host,
        remoteAddress: request.ip,
      }),
    },
  };
}

function openApiOptions(issuer: string) {
  return {
    openapi: {
      openapi: '3.1.0',
      info: { title: 'Lavin Core API', version: '0.1.0' },
      servers: [{ url: API_PREFIX }],
      components: {
        securitySchemes: {
          oidc: {
            type: 'openIdConnect' as const,
            openIdConnectUrl: `${issuer}/.well-known/openid-configuration`,
          },
        },
      },
      security: [{ oidc: [] }],
    },
    // Carries each route's permission and feature flag into the document as `x-permission` and
    // `x-feature` (contract fields).
    transform: (input: Parameters<typeof jsonSchemaTransform>[0]) => {
      const output = jsonSchemaTransform(input);
      const { permission, feature } = input.route.config ?? {};
      const flag = feature ? { 'x-feature': feature } : {};
      return { ...output, schema: { ...output.schema, 'x-permission': permission, ...flag } };
    },
  };
}
