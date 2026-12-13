// The sandbox the override and squid.conf describe (ADR-012 §5): own internal network, non-root,
// read-only, no capabilities, limits, egress only through the proxy to Lavin and manifest hosts.
import { describe, expect, it } from 'vitest';
import { clientId, renderOverride, slug } from './compose.ts';
import { manifestSchema } from './manifest.ts';
import { renderSquidConf } from './squid.ts';

const manifest = manifestSchema.parse({
  schema: 1,
  id: 'acme.lead-sync',
  version: '1.0.0',
  name: 'Lead sync',
  publisher: 'acme',
  license: 'MIT',
  image: { digest: `sha256:${'a'.repeat(64)}` },
  sbom: { sha256: 'b'.repeat(64) },
  egress: ['api.example.com'],
  resources: { cpus: 1, memory_mb: 512 },
});
const context = {
  tenantId: '00000000-0000-4000-8000-000000000001',
  apiUrl: 'http://host.docker.internal:3001',
  issuer: 'http://keycloak:8080/realms/lavin',
};
const DATA_SERVICES = ['postgres', 'valkey', 'nats', 'seaweedfs', 'jitsi-web', 'jitsi-prosody'];

describe('renderOverride', () => {
  const override = JSON.parse(
    renderOverride([{ manifest, image: 'lavin-plugin/acme--lead-sync:1.0.0' }], context),
  );
  const plugin = override.services['plugin-acme--lead-sync'];
  const proxy = override.services['plugin-acme--lead-sync-proxy'];

  it('runs the plugin locked down on its own internal network', () => {
    expect(plugin).toMatchObject({
      profiles: ['plugins'],
      pull_policy: 'never',
      user: '65532:65532',
      read_only: true,
      cap_drop: ['ALL'],
      security_opt: ['no-new-privileges:true'],
      mem_limit: '512m',
      cpus: 1,
      networks: ['plugin-acme--lead-sync'],
    });
    expect(override.networks['plugin-acme--lead-sync']).toEqual({ internal: true });
    expect(plugin.environment.HTTPS_PROXY).toBe('http://plugin-acme--lead-sync-proxy:3128');
    expect(plugin.environment.LAVIN_CLIENT_ID).toBe(clientId(manifest.id, context.tenantId));
    expect(JSON.stringify(plugin.environment)).not.toMatch(/PASSWORD|SECRET|KEK/);
  });

  it('gives only the proxy a way out, through edge', () => {
    expect(proxy.networks).toEqual(['plugin-acme--lead-sync', 'edge']);
    expect(proxy).toMatchObject({ read_only: true, cap_drop: ['ALL'] });
    for (const service of [plugin, proxy])
      for (const network of service.networks)
        expect(['data', 'app', 'meet', 'phone']).not.toContain(network);
    expect(Object.keys(override.services).some((name) => DATA_SERVICES.includes(name))).toBe(false);
  });

  it('maps ids one-to-one to compose names', () => {
    expect(slug('acme.lead-sync')).toBe('acme--lead-sync');
    expect(slug('acme-lead.sync')).toBe('acme-lead--sync');
  });
});

describe('renderSquidConf', () => {
  const conf = renderSquidConf({
    pluginId: manifest.id,
    egress: manifest.egress,
    lavinUrls: [context.apiUrl, context.issuer],
  });
  const access = conf.split('\n').filter((line) => line.startsWith('http_access'));

  it('allows Lavin by host and port, then denies private addresses, then manifest hosts', () => {
    expect(conf).toContain('acl lavin_0 dstdomain host.docker.internal');
    expect(conf).toContain('acl lavin_0_port port 3001');
    expect(conf).toContain('acl lavin_1 dstdomain keycloak');
    expect(conf).toContain('acl egress_hosts dstdomain api.example.com');
    expect(access).toEqual([
      'http_access allow lavin_0 lavin_0_port',
      'http_access allow lavin_1 lavin_1_port',
      'http_access deny to_private',
      'http_access deny !web_ports',
      'http_access allow egress_hosts',
      'http_access deny all',
    ]);
    expect(conf).toMatch(/acl to_private dst .*10\.0\.0\.0\/8 .*172\.16\.0\.0\/12 .*fc00::\/7/);
  });

  it('allows nothing else when the manifest lists no egress host', () => {
    const closed = renderSquidConf({ pluginId: 'acme.x', egress: [], lavinUrls: [] });
    expect(closed.split('\n').filter((line) => line.startsWith('http_access'))).toEqual([
      'http_access deny to_private',
      'http_access deny !web_ports',
      'http_access deny all',
    ]);
  });
});
