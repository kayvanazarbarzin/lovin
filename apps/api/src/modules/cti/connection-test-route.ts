// POST /cti/connections/{id}/test (T-219, AT-14). The newest pending version is tested where the
// tenant setting `cti.connection_test_mode` says: by default a cti-gateway runs it (the API queues
// the request and waits for the stored result), with 'api' the API logs in to AMI itself. The result
// is applied under the connection lock; a version that stopped being pending meanwhile → 409.
// T-551: a plugin connection is always tested here, by its adapter's `/health` and `/capabilities`
// signed with the version's events secret (the API joins `lavin-plugin-adapters` like the
// gateways); the result keeps the verified capabilities (declared ∩ offered).
import { setTimeout as sleep } from 'node:timers/promises';
import { testConnectionVersion } from '@lavin/cti-gateway';
import { adapterBaseUrl, probeAdapter } from '@lavin/http';
import { readConnectionTestMode, readSecret, type ConnectionTestMode } from '@lavin/settings';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { Actor } from './connection-changes.ts';
import { actorOf, lockedConnection, toView, type ConnectionOptions } from './connection-http.ts';
import * as schema from './connection-schema.ts';
import {
  applyTest,
  pendingVersion,
  requestTest,
  type PendingVersion,
  type TestResult,
} from './connection-versions.ts';
import { adapterPlugin } from '../plugin-drivers/index.ts';
import { CONFIGURE, findConnection, type ConnectionRow } from './connections.ts';

const POLL_MS = 250;

type Outcome = TestResult | 'timeout' | 'replaced';
/** A failed plugin test keeps its version pending (T-551). */
type TestState = 'active' | 'failed' | 'pending';

/** The gateway's stored result, unless the wait runs out or the version is replaced. */
async function gatewayResult(
  options: ConnectionOptions,
  connectionId: string,
  version: number,
): Promise<Outcome> {
  await requestTest(options.pool, connectionId, version);
  const deadline = Date.now() + (options.testTimeoutMs ?? 25_000);
  while (Date.now() < deadline) {
    await sleep(POLL_MS);
    const pending = await pendingVersion(options.pool, connectionId);
    if (pending?.version !== version) return 'replaced';
    if (pending.test_result) return pending.test_result;
  }
  return 'timeout';
}

/** A plugin connection's test; the result also carries what it verified. */
async function runPluginTest(
  options: ConnectionOptions,
  input: { connection: ConnectionRow; pending: PendingVersion; declared: string[] },
): Promise<TestResult> {
  const { connection, pending, declared } = input;
  const address = { tenantId: connection.tenant_id, name: pending.events_secret };
  const secret = await readSecret(options.pool, options.kek, address);
  if (!secret) throw new Error('PBX connection events secret missing');
  const baseUrl = (options.pluginAdapterUrl ?? adapterBaseUrl)(connection.plugin_id ?? '');
  const target = { baseUrl, account: connection.id, secret };
  const probe = await probeAdapter(target, { kind: 'pbx', declared });
  const { ok, latency_ms, checks, verified } = probe;
  return { ok, latency_ms, checks, capabilities: verified };
}

function runTest(
  options: ConnectionOptions,
  input: { connectionId: string; pending: PendingVersion; mode: ConnectionTestMode },
): Promise<Outcome> {
  const { connectionId, pending, mode } = input;
  return mode === 'api'
    ? testConnectionVersion(options, pending)
    : gatewayResult(options, connectionId, pending.version);
}

/** The plugin driving the connection, or why it cannot (a 422 code); undefined for AMI. */
function connectionPlugin(options: ConnectionOptions, connection: ConnectionRow) {
  const pluginId = connection.plugin_id;
  if (!pluginId) return undefined;
  return adapterPlugin(options.pool, { tenantId: connection.tenant_id, pluginId, kind: 'pbx' });
}

type TestRequest = FastifyRequest<{ Params: { id: string } }>;

function applyResult(
  options: ConnectionOptions,
  input: {
    http: { request: TestRequest; reply: FastifyReply };
    actor: Actor;
    test: { version: number; mode: ConnectionTestMode; result: TestResult };
  },
) {
  const { request, reply } = input.http;
  const { actor } = input;
  const { version, mode, result } = input.test;
  return transaction(options.pool, async (tx) => {
    const locked = await lockedConnection(options, { tx, request, reply });
    if (!locked) return reply;
    if (!(await applyTest(tx, { actor, connection: locked, version }, result)))
      return sendProblem(request, reply, { status: 409, code: 'VERSION_CHANGED' });
    const updated = await findConnection(tx, { access: actor.access, id: locked.id });
    const state: TestState = result.ok ? 'active' : locked.plugin_id ? 'pending' : 'failed';
    const { ok, latency_ms, checks } = result;
    return { ok, latency_ms, checks, version, state, mode, connection: toView(updated ?? locked) };
  });
}

export function connectionTestRoute(options: ConnectionOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const routeSchema = {
      tags: ['cti'],
      params: schema.idParams,
      response: { 200: schema.testResult },
    };
    const config = { permission: CONFIGURE } as const;
    app.post(
      '/cti/connections/:id/test',
      { config, schema: routeSchema },
      async (request, reply) => {
        const actor = actorOf(request);
        const id = request.params.id;
        const connection =
          actor && (await findConnection(options.pool, { access: actor.access, id }));
        if (!actor || !connection)
          return sendDenied(options.audit, request, reply, { status: 404, action: CONFIGURE });
        const plugin = await connectionPlugin(options, connection);
        if (typeof plugin === 'string')
          return sendProblem(request, reply, { status: 422, code: plugin });
        const pending = await pendingVersion(options.pool, id);
        if (!pending)
          return sendProblem(request, reply, { status: 409, code: 'NO_PENDING_VERSION' });
        const tenantId = connection.tenant_id;
        const mode = plugin ? 'api' : await readConnectionTestMode(options.pool, tenantId);
        const result = plugin
          ? await runPluginTest(options, { connection, pending, declared: plugin.capabilities })
          : await runTest(options, { connectionId: id, pending, mode });
        if (result === 'timeout')
          return sendProblem(request, reply, { status: 504, code: 'TEST_TIMEOUT' });
        if (result === 'replaced')
          return sendProblem(request, reply, { status: 409, code: 'VERSION_CHANGED' });
        const test = { version: pending.version, mode, result };
        return applyResult(options, { http: { request, reply }, actor, test });
      },
    );
  };
}
