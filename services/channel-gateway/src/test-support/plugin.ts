// Helpers for the plugin channel integration test (T-548): a stub plugin serving the adapter routes
// (docs/api/plugin-adapter.yaml) and the rows that make a plugin, enabled for a tenant, drive a
// channel account.
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { verifySignature } from '@lavin/http';
import { freePort } from '@lavin/test-kit';
import type pg from 'pg';

/** What the stub answers; tests change it between steps. */
export interface StubPlugin {
  /** Accounts whose `/health` the stub answers with 503. */
  down: Set<string>;
  /** The stub's `/capabilities`. */
  offered: string[];
  /** Every send it received, in order. */
  sends: { body: unknown; signed: boolean }[];
}

const read = (request: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    request.on('end', () => resolve(body));
  });

function route(plugin: StubPlugin, path: string, body: string): [number, unknown] {
  if (path.endsWith('/channel/send')) {
    plugin.sends.push({ body: JSON.parse(body) as unknown, signed: true });
    return [200, { provider_ref: `sms-${plugin.sends.length}` }];
  }
  if (path.endsWith('/health')) {
    const down = [...plugin.down].some((id) => path.includes(id));
    return down ? [503, {}] : [200, { up: true }];
  }
  if (path.endsWith('/capabilities')) return [200, { channel: plugin.offered }];
  return [404, {}];
}

/** The plugin's adapter routes; every call must carry Lavin's signature under `secret`. */
export async function startStubPlugin(
  plugin: StubPlugin,
  secret: string,
): Promise<{ url: string; server: Server }> {
  const port = await freePort();
  const server = createServer((request, response) => {
    void read(request).then((body) => {
      const path = request.url ?? '';
      const signed = verifySignature(secret, request.headers, {
        method: request.method ?? '',
        path,
        body,
      });
      const [status, json] = signed ? route(plugin, path, body) : [401, {}];
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(json));
    });
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${port}`, server };
}

/** An installed plugin with a text + webhook channel adapter, enabled for `tenantId`. */
export async function installTestPlugin(pool: pg.Pool, tenantId: string, id: string) {
  const digest = `sha256:${'a'.repeat(64)}`;
  const manifest = { id, adapters: { channel: { capabilities: ['text', 'webhook'] } } };
  await pool.query(
    `INSERT INTO conf.plugin (id, version, publisher, publisher_key, image_digest, license, manifest,
                              client_jwk)
     VALUES ($1, '1.0.0', 'acme', $2, $2, 'MIT', $3, '{}')`,
    [id, digest, JSON.stringify(manifest)],
  );
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO auth.role (tenant_id, key, name_fa) VALUES ($1, $2, 'x') RETURNING id",
    [tenantId, `service.plugin.${id}`],
  );
  await pool.query(
    `INSERT INTO conf.plugin_tenant (tenant_id, plugin_id, enabled, plugin_version, permissions,
       scope_type, client_id, role_id, requested_by, approved_by, changed_by)
     VALUES ($1, $2, true, '1.0.0', '{}', 'tenant', $3, $4, $5, $6, $6)`,
    [tenantId, id, `plugin.${id}.${tenantId}`, rows[0]?.id, randomUUID(), randomUUID()],
  );
}

export interface TestPluginAccount {
  tenantId: string;
  id: string;
  alias: string;
  pluginId: string;
  matrix: object;
  /** Names of the stored secrets Lavin signs with and checks webhooks with. */
  secrets: { credential: string; webhook: string };
}

export async function addPluginAccount(pool: pg.Pool, input: TestPluginAccount) {
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, plugin_id, alias, display_name,
       credential_ref, webhook_secret_ref, capabilities, status)
     SELECT $1, $2, 'plugin', $3, $4, 'SMS plugin', c.id, w.id, $5, 'active'
       FROM conf.secret_ref c, conf.secret_ref w
      WHERE c.tenant_id = $2 AND c.name = $6
        AND w.tenant_id = $2 AND w.name = $7`,
    [
      input.id,
      input.tenantId,
      input.pluginId,
      input.alias,
      JSON.stringify(input.matrix),
      input.secrets.credential,
      input.secrets.webhook,
    ],
  );
}
