// T-551 test helpers: a stub plugin serving the adapter contract (docs/api/plugin-adapter.yaml) for
// channel accounts and PBX connections, and the registry rows that install a plugin and switch it on
// or off for a tenant (as `pnpm plugin:install` and a second admin's approval would).
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { verifySignature } from '@lavin/http';
import type pg from 'pg';

/** What the stub answers; tests change it between steps. */
export interface StubAdapter {
  /** Secrets the stub accepts a signature under (the plugin's copy of each account's secret). */
  secrets: Set<string>;
  offered: { channel: string[]; pbx: string[] };
  /** Bodies of `POST /channel/send`, in order. */
  sends: unknown[];
}

const read = (request: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    request.on('end', () => resolve(body));
  });

function answer(stub: StubAdapter, path: string, body: string): [number, unknown] {
  const route = path.replace(/^\/adapter\/v1\/[^/]+/, '').split('?')[0];
  if (route === '/health') return [200, { up: true }];
  if (route === '/capabilities') return [200, stub.offered];
  if (route === '/channel/send') {
    stub.sends.push(JSON.parse(body) as unknown);
    return [200, { provider_ref: `stub-${stub.sends.length}` }];
  }
  return [404, {}];
}

export async function startStubAdapter(
  stub: StubAdapter,
): Promise<{ url: string; server: Server }> {
  const server = createServer((request, response) => {
    void read(request).then((body) => {
      const path = request.url ?? '';
      const signed = { method: request.method ?? '', path, body };
      const ok = [...stub.secrets].some((secret) =>
        verifySignature(secret, request.headers, signed),
      );
      const [status, json] = ok ? answer(stub, path, body) : [401, {}];
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(json));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

export interface TestPlugin {
  id: string;
  adapters: Record<string, { capabilities: string[] }>;
}

/** Installs the plugin for the deployment (no tenant uses it yet). */
export async function installPlugin(pool: pg.Pool, plugin: TestPlugin) {
  const digest = `sha256:${'c'.repeat(64)}`;
  const manifest = { id: plugin.id, name: `Plugin ${plugin.id}`, adapters: plugin.adapters };
  await pool.query(
    `INSERT INTO conf.plugin (id, version, publisher, publisher_key, image_digest, license, manifest,
                              client_jwk)
     VALUES ($1, '1.0.0', 'acme', $2, $2, 'MIT', $3, '{}')`,
    [plugin.id, digest, JSON.stringify(manifest)],
  );
}

/** Switches the plugin on or off for the tenant (on = a role and two different admins). */
export async function switchPlugin(
  pool: pg.Pool,
  input: { tenantId: string; pluginId: string; enabled: boolean },
) {
  const { tenantId, pluginId, enabled } = input;
  const roleKey = `service.plugin.${pluginId}`;
  const role = enabled
    ? await pool.query<{ id: string }>(
        `INSERT INTO auth.role (tenant_id, key, name_fa) VALUES ($1, $2, 'x')
         ON CONFLICT (tenant_id, key) DO UPDATE SET name_fa = 'x' RETURNING id`,
        [tenantId, roleKey],
      )
    : null;
  await pool.query(
    `INSERT INTO conf.plugin_tenant (tenant_id, plugin_id, enabled, plugin_version, permissions,
       scope_type, client_id, role_id, requested_by, approved_by, changed_by)
     VALUES ($1, $2, $3, '1.0.0', '{}', 'tenant', $4, $5, $6, $7, $7)
     ON CONFLICT (tenant_id, plugin_id) DO UPDATE SET enabled = excluded.enabled,
       role_id = excluded.role_id`,
    [
      tenantId,
      pluginId,
      enabled,
      `plugin.${pluginId}.${tenantId}`,
      role?.rows[0]?.id ?? null,
      randomUUID(),
      randomUUID(),
    ],
  );
}
