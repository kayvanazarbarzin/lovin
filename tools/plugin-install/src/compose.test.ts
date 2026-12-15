// The sandbox the override and squid.conf describe (ADR-012 §5): own internal network, non-root,
// read-only, no capabilities, limits, egress only through the proxy to Lavin and manifest hosts.
import { describe, expect, it } from 'vitest';
import { clientId, renderOverride, slug, type ComposeContext } from './compose.ts';
import { manifestSchema } from './manifest.ts';
import { renderSquidConf } from './squid.ts';
import { uiOrigin } from './ui.ts';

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
  issuer: 'http://host.docker.internal:8080/realms/lavin',
};
const DATA_SERVICES = ['postgres', 'valkey', 'nats', 'seaweedfs', 'jitsi-web', 'jitsi-prosody'];

describe('renderOverride', () => {
  const override = JSON.parse(
    renderOverride(
      [{ manifest, image: 'lavin-plugin/acme--lead-sync:1.0.0', uiPort: null }],
      context,
    ),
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
      memswap_limit: '512m',
      cpus: 1,
      networks: ['plugin-acme--lead-sync'],
    });
    expect(override.networks['plugin-acme--lead-sync']).toEqual({
      internal: true,
      driver_opts: {
        'com.docker.network.bridge.gateway_mode_ipv4': 'isolated',
        'com.docker.network.bridge.gateway_mode_ipv6': 'isolated',
      },
    });
    expect(plugin.environment.HTTPS_PROXY).toBe('http://plugin-acme--lead-sync-proxy:3128');
    expect(plugin.environment.LAVIN_CLIENT_ID).toBe(clientId(manifest.id, context.tenantId));
    expect(JSON.stringify(plugin.environment)).not.toMatch(/PASSWORD|SECRET|KEK/);
    expect(plugin.environment.LAVIN_UI_PORT).toBeUndefined();
    expect(proxy.ports).toBeUndefined();
  });

  it("publishes a plugin's pages through its proxy on the host loopback only (T-547)", () => {
    const withUi = JSON.parse(
      renderOverride([{ manifest, image: 'lavin-plugin/x:1', uiPort: 9101 }], context),
    );
    expect(withUi.services['plugin-acme--lead-sync-proxy'].ports).toEqual(['127.0.0.1:9101:3129']);
    expect(withUi.services['plugin-acme--lead-sync'].environment.LAVIN_UI_PORT).toBe('8080');
    expect(withUi.services['plugin-acme--lead-sync'].ports).toBeUndefined();
  });

  it("tells a plugin with pages its own origin and Lavin's web origin (T-549)", () => {
    const plugin = { manifest, image: 'lavin-plugin/x:1', uiPort: 9101 };
    const origins = { uiOrigin: 'https://acme.plugins.example.ir' };
    const web = { ...context, webOrigin: 'https://lavin.example.ir' };
    const environment = (plugins: Parameters<typeof renderOverride>[0], at: ComposeContext = web) =>
      JSON.parse(renderOverride(plugins, at)).services['plugin-acme--lead-sync'].environment;
    expect(environment([{ ...plugin, ...origins }])).toMatchObject({
      LAVIN_UI_ORIGIN: 'https://acme.plugins.example.ir',
      LAVIN_WEB_ORIGIN: 'https://lavin.example.ir',
    });
    const withoutPages = environment([{ ...plugin, uiPort: null, ...origins }]);
    expect(withoutPages.LAVIN_UI_ORIGIN).toBeUndefined();
    expect(withoutPages.LAVIN_WEB_ORIGIN).toBeUndefined();
    expect(environment([plugin], context).LAVIN_WEB_ORIGIN).toBeUndefined();
  });

  it('gives only the proxy a way out, on its own bridge rather than the stack networks', () => {
    expect(proxy.networks).toEqual(['plugin-acme--lead-sync', 'plugin-egress']);
    expect(override.networks['plugin-egress']).toEqual({});
    expect(proxy).toMatchObject({ read_only: true, cap_drop: ['ALL'] });
    for (const service of [plugin, proxy])
      for (const network of service.networks)
        expect(['data', 'app', 'meet', 'phone', 'edge']).not.toContain(network);
    expect(Object.keys(override.services).some((name) => DATA_SERVICES.includes(name))).toBe(false);
  });

  it('starts the proxy after its plugin, so Squid can resolve its peer (T-549)', () => {
    expect(proxy.depends_on).toEqual({
      'plugin-acme--lead-sync': { condition: 'service_started', restart: true },
    });
    expect(plugin.depends_on).toBeUndefined();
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
    ui: false,
    ...context,
  });
  const access = conf.split('\n').filter((line) => line.startsWith('http_access'));

  it('allows the API, only the token endpoints of the issuer, then manifest hosts', () => {
    expect(conf).toContain('acl lavin_0 dstdomain -n host.docker.internal');
    expect(conf).toContain('acl lavin_0_port port 3001');
    expect(conf).toContain('acl lavin_1_port port 8080');
    expect(conf).toContain(
      'acl lavin_1_path urlpath_regex ^/realms/lavin/(protocol/openid-connect/(token|certs)|\\.well-known/openid-configuration)$',
    );
    expect(conf).toContain('acl egress_hosts dstdomain -n api.example.com');
    expect(access).toEqual([
      'http_access allow !CONNECT lavin_0 lavin_0_port',
      'http_access allow !CONNECT lavin_1 lavin_1_port lavin_1_path',
      'http_access deny CONNECT !ssl_port',
      'http_access deny !web_ports',
      'http_access deny to_private',
      'http_access allow egress_hosts',
      'http_access deny all',
    ]);
    expect(conf).toMatch(
      /acl to_private dst .*10\.0\.0\.0\/8 .*172\.16\.0\.0\/12 .*64:ff9b::\/96 .*fc00::\/7/,
    );
  });

  it('tunnels to an https Lavin by CONNECT on its port, and allows nothing else without egress', () => {
    const closed = renderSquidConf({
      pluginId: 'acme.x',
      egress: [],
      apiUrl: 'https://lavin.example.ir',
      issuer: 'https://lavin.example.ir/realms/lavin',
      ui: false,
    });
    expect(closed).not.toContain('urlpath_regex');
    expect(closed.split('\n').filter((line) => line.startsWith('http_access'))).toEqual([
      'http_access allow CONNECT lavin_0 lavin_0_port',
      'http_access allow CONNECT lavin_1 lavin_1_port',
      'http_access deny CONNECT !ssl_port',
      'http_access deny !web_ports',
      'http_access deny to_private',
      'http_access deny all',
    ]);
  });
});

describe('plugin pages (T-547)', () => {
  it('reverse-proxies the UI port to the plugin only, before the private-range deny', () => {
    const conf = renderSquidConf({ pluginId: manifest.id, egress: [], ui: true, ...context });
    expect(conf).toContain(
      'http_port 3129 accel no-vhost defaultsite=plugin-acme--lead-sync name=ui',
    );
    expect(conf).toContain(
      'cache_peer plugin-acme--lead-sync parent 8080 0 no-query no-digest originserver name=pages',
    );
    expect(conf).toContain('cache_peer_access pages deny all');
    expect(conf).toContain('never_direct allow ui');
    const access = conf.split('\n').filter((line) => line.startsWith('http_access'));
    expect(access.slice(0, 2)).toEqual([
      'http_access allow ui',
      'http_access allow !CONNECT lavin_0 lavin_0_port',
    ]);
  });

  it('needs a bare https origin (http only on localhost) when slots are declared', () => {
    const slotted = manifestSchema.parse({ ...manifest, slots: ['lead.panel'] });
    expect(uiOrigin(manifest, undefined)).toBeNull();
    expect(uiOrigin(slotted, 'https://acme.plugins.example.ir')).toBe(
      'https://acme.plugins.example.ir',
    );
    expect(uiOrigin(slotted, 'http://127.0.0.1:9300')).toBe('http://127.0.0.1:9300');
    expect(() => uiOrigin(slotted, undefined)).toThrow(/UI_ORIGIN_REQUIRED/);
    for (const bad of [
      'http://acme.example.ir',
      'https://acme.example.ir/',
      'https://acme.example.ir/app',
      'https://user@acme.example.ir',
      'javascript:alert(1)',
    ])
      expect(() => uiOrigin(slotted, bad)).toThrow(/UI_ORIGIN_INVALID/);
  });

  it('accepts only the fixed slot names', () => {
    expect(manifestSchema.safeParse({ ...manifest, slots: ['account.panel'] }).success).toBe(false);
    expect(
      manifestSchema.safeParse({ ...manifest, slots: ['nav.entry', 'nav.entry'] }).success,
    ).toBe(false);
  });
});
