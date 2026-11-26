// Liveness (process up) and readiness (every dependency answers within 2 s). Ops endpoints:
// public, outside /api/v1 and hidden from the OpenAPI document.
import type { NatsConnection } from '@nats-io/transport-node';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { z } from 'zod';

export type ReadinessCheck = () => Promise<void>;

const CHECK_TIMEOUT_MS = 2_000;
const readySchema = z.object({
  status: z.enum(['ok', 'unavailable']),
  checks: z.record(z.string(), z.enum(['up', 'down'])),
});

export function databaseCheck(pool: pg.Pool): ReadinessCheck {
  return async () => {
    await pool.query('SELECT 1');
  };
}

export function natsCheck(connection: NatsConnection): ReadinessCheck {
  return async () => {
    if (connection.isClosed()) throw new Error('NATS connection closed');
    await connection.flush();
  };
}

export function healthRoutes(checks: Record<string, ReadinessCheck>): FastifyPluginAsyncZod {
  return async (app) => {
    const common = { config: { permission: 'public' as const } };
    app.get('/health/live', { ...common, schema: { hide: true } }, () => ({ status: 'ok' }));
    app.get(
      '/health/ready',
      { ...common, schema: { hide: true, response: { 200: readySchema, 503: readySchema } } },
      async (_request, reply) => {
        const names = Object.keys(checks);
        const results = await Promise.all(names.map((name) => passes(checks[name])));
        const report = Object.fromEntries(
          names.map((name, i) => [name, results[i] ? ('up' as const) : ('down' as const)]),
        );
        const ready = results.every(Boolean);
        return reply
          .code(ready ? 200 : 503)
          .send({ status: ready ? 'ok' : 'unavailable', checks: report });
      },
    );
  };
}

async function passes(check: ReadinessCheck | undefined): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), CHECK_TIMEOUT_MS);
  });
  try {
    await Promise.race([check?.(), timeout]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
