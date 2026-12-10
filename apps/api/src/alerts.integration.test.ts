// @integration — T-412: a seeded 5xx burst through the real API app (its request histogram over
// OTLP → Collector → Prometheus with the repo's Lavin rules) fires LavinApiErrorRate, and the
// repo's Alertmanager config posts it, with the webhook token, to the receiver (the worker's
// `POST /alerts` in production, a capture server here; the mail itself: the worker's test). The
// burst: a readiness dependency goes down, so `/health/ready` answers 503 among healthy traffic.
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { startTelemetry, stopTelemetry } from '@lavin/observability/sdk';
import {
  disableRyukOnWindows,
  freePort,
  startObservability,
  type StartedObservability,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';

disableRyukOnWindows();
const token = randomBytes(24).toString('hex');
const posted: { authorization: string | undefined; body: string }[] = [];
const receiver = createServer((request, response) => {
  let body = '';
  request.on('data', (chunk: Buffer) => (body += chunk.toString()));
  request.on('end', () => {
    posted.push({ authorization: request.headers.authorization, body });
    response.end('{}');
  });
});
let obs: StartedObservability;
let app: FastifyInstance;
let apiUrl = '';
let databaseUp = true;

beforeAll(async () => {
  const port = await freePort();
  // Alertmanager runs in Docker and reaches this process through the host gateway.
  receiver.listen(port, '0.0.0.0');
  await once(receiver, 'listening');
  obs = await startObservability({
    webhookUrl: `http://host.docker.internal:${port}/alerts`,
    token,
  });
  Object.assign(process.env, {
    OTEL_EXPORTER_OTLP_ENDPOINT: obs.otlpEndpoint,
    OTEL_METRIC_EXPORT_INTERVAL: '5000',
    OTEL_TRACES_EXPORTER: 'none',
    OTEL_LOGS_EXPORTER: 'none',
  });
  startTelemetry('lavin-api');
  app = await buildApp({
    verifyToken: async () => ({ ok: false, reason: 'invalid' }),
    authorizer: {
      access: async () => {
        throw new Error('no caller is authenticated in this test');
      },
    },
    audit: { write: async () => undefined, list: async () => ({ items: [], next_cursor: null }) },
    readiness: {
      database: async () => {
        if (!databaseUp) throw new Error('database down');
      },
    },
    issuer: 'http://keycloak.test/realms/lavin',
  });
  apiUrl = await app.listen({ port: 0, host: '127.0.0.1' });
}, 600_000);

afterAll(async () => {
  await app?.close();
  await stopTelemetry();
  receiver.close();
  await obs?.stop();
}, 120_000);

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Two requests every half second (a live and a readiness check) for at most `forMs`; true when
 * `until` became true first. */
async function traffic(until: () => boolean, forMs: number) {
  for (const deadline = Date.now() + forMs; Date.now() < deadline;) {
    if (until()) return true;
    await Promise.all([fetch(`${apiUrl}/health/live`), fetch(`${apiUrl}/health/ready`)]);
    await pause(500);
  }
  return false;
}

interface Notification {
  status: string;
  alerts: { status: string; labels: Record<string, string> }[];
}

const errorRateFiring = () =>
  posted.some(({ body }) => {
    const notification = JSON.parse(body) as Notification;
    return notification.alerts.some(
      (alert) => alert.labels['alertname'] === 'LavinApiErrorRate' && alert.status === 'firing',
    );
  });

describe('API error-rate alert (T-412)', () => {
  it('a 5xx burst fires LavinApiErrorRate, posted to the webhook with its token', async () => {
    // Healthy traffic first: rate() needs earlier samples of the series to compare with.
    await traffic(() => false, 30_000);
    databaseUp = false;
    const burstAt = Date.now();
    expect(await traffic(errorRateFiring, 360_000)).toBe(true);
    // Rule window: `for: 2m` after 5% over 5m, plus scrape/evaluation and group_wait (30 s).
    expect((Date.now() - burstAt) / 60_000).toBeLessThan(5);
    expect(posted.every((post) => post.authorization === `Bearer ${token}`)).toBe(true);

    const query = 'http_server_request_duration_seconds_count{http_response_status_code="503"}';
    const response = await fetch(
      `${obs.prometheusUrl}/api/v1/query?${new URLSearchParams({ query })}`,
    );
    const series = (await response.json()) as {
      data: { result: { metric: Record<string, string> }[] };
    };
    expect(series.data.result.map((item) => item.metric['http_route'])).toEqual(['/health/ready']);
  }, 480_000);
});
