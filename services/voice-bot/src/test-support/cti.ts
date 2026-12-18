// Test support (T-559): the API's CTI routes and the CTI runtime in this process, on the bot tests'
// database, so a hand-off takes the production path: the bot asks the API as its own service
// principal (role service.voice-bot from the org install), and cti-gateway redirects the call. Each
// tenant gets its own connection to its PBX (the test PBX's connections each record every call) and
// the bot role. The bot itself has no PBX account.
import { randomBytes } from 'node:crypto';
import { buildApp, createAuditStore, createTokenVerifier, ctiRoutes, grantVoiceBot } from '@lavin/api';
import { loadAccess } from '@lavin/authz';
import { startCtiRuntime } from '@lavin/cti-gateway';
import { isFeatureEnabled, kekFromBytes, storeSecret, type Kek } from '@lavin/settings';
import type pg from 'pg';
import type { TestGateway } from './gateway.ts';
import type { AmiPbx } from './pbx.ts';

async function startApi(gateway: TestGateway) {
  const { pool, issuer } = gateway;
  const audit = createAuditStore(pool);
  const app = await buildApp({
    verifyToken: createTokenVerifier({ issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer }, async () => issuer.publicKey),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    features: { enabled: (tenantId, key) => isFeatureEnabled(pool, tenantId, key) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [ctiRoutes({ pool, audit })],
  });
  return { app, baseUrl: await app.listen({ host: '127.0.0.1', port: 0 }) };
}

async function grant(pool: pg.Pool, tenantId: string) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await grantVoiceBot(client, tenantId);
    await client.query('COMMIT');
  } finally {
    client.release();
  }
}

/** A connection of `tenantId` to its PBX with that PBX's AMI secrets and contexts. */
async function connect(pool: pg.Pool, kek: Kek, input: { tenantId: string; pbx: AmiPbx }) {
  const secret = async (name: string, username: string, value: string) => {
    await storeSecret(pool, kek, { tenantId: input.tenantId, name }, JSON.stringify({ username, secret: value }));
    const { rows } = await pool.query<{ id: string }>('SELECT id FROM conf.secret_ref WHERE tenant_id = $1 AND name = $2', [
      input.tenantId,
      name,
    ]);
    return rows[0]?.id;
  };
  const { pbx, secrets, contexts } = input.pbx;
  await pool.query(
    `INSERT INTO call.pbx_connection (tenant_id, name, host, port, tls, events_cred_ref, control_cred_ref,
       inbound_contexts, outbound_context, status) VALUES ($1, 'PBX', $2, $3, false, $4, $5, $6, $7, 'disconnected')`,
    [
      input.tenantId,
      pbx.getHost(),
      pbx.getMappedPort(5038),
      await secret('cti.events', 'lavin-events', secrets.events),
      await secret('cti.control', 'lavin-control', secrets.control),
      [contexts.inbound],
      contexts.outbound,
    ],
  );
}

export async function startTestCti(gateway: TestGateway, links: { tenantId: string; pbx: AmiPbx }[]) {
  const kek = kekFromBytes(randomBytes(32));
  for (const link of links) {
    await connect(gateway.pool, kek, link);
    await grant(gateway.pool, link.tenantId);
  }
  const api = await startApi(gateway);
  const runtime = startCtiRuntime({ pool: gateway.pool, kek, pollMs: 300, dialPollMs: 100, onError: () => undefined });
  return {
    baseUrl: api.baseUrl,
    running: () => runtime.running().length,
    async stop() {
      await runtime.stop();
      await api.app.close();
    },
  };
}

export type TestCti = Awaited<ReturnType<typeof startTestCti>>;
