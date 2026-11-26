// Fastify app: Zod type provider, correlation id, problem+json, default-deny auth under /api/v1,
// OpenAPI generated from the route schemas. Dependencies are injected so tests use real ones.
import { randomUUID } from 'node:crypto';
import swagger from '@fastify/swagger';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { bearerToken, type Principal, type VerifyToken } from './auth.ts';
import { healthRoutes, type ReadinessCheck } from './health.ts';
import { meRoutes } from './me.ts';
import { registerProblemHandlers, sendProblem } from './problem.ts';

export const API_PREFIX = '/api/v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `public`, `authenticated`, or a permission key from docs/security/permission-matrix.csv. */
export type RoutePermission = 'public' | 'authenticated' | `${string}.${string}.${string}`;

declare module 'fastify' {
  interface FastifyRequest {
    principal?: Principal;
  }
  interface FastifyContextConfig {
    permission?: RoutePermission;
  }
}

export interface AppOptions {
  verifyToken: VerifyToken;
  readiness: Record<string, ReadinessCheck>;
  issuer: string;
  logger?: boolean;
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? false,
    // request.id is the correlation id (logged as reqId); taken from a valid X-Correlation-ID.
    requestIdHeader: false,
    genReqId: (request) => {
      const incoming = request.headers['x-correlation-id'];
      return typeof incoming === 'string' && UUID.test(incoming) ? incoming : randomUUID();
    },
  }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.addHook('onRoute', (route) => {
    // Default deny starts here: a route that does not say who may call it does not start.
    if (!route.config?.permission) throw new Error(`${route.method} ${route.url}: no permission`);
  });
  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-correlation-id', request.id);
  });
  registerProblemHandlers(app);
  await app.register(swagger, openApiOptions(options.issuer));
  await app.register(healthRoutes(options.readiness));
  await app.register(
    async (api) => {
      api.addHook('onRequest', authenticate(options.verifyToken));
      await api.register(meRoutes);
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

function authenticate(verifyToken: VerifyToken) {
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
    // Fine-grained permissions need the authz engine (T-011); until then they are denied.
    if (permission !== 'authenticated') {
      return sendProblem(request, reply, { status: 403, code: 'AUTHZ_DENIED' });
    }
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
    // Carries each route's permission into the document as `x-permission` (contract field).
    transform: (input: Parameters<typeof jsonSchemaTransform>[0]) => {
      const output = jsonSchemaTransform(input);
      const permission = input.route.config?.permission;
      return { ...output, schema: { ...output.schema, 'x-permission': permission } };
    },
  };
}
