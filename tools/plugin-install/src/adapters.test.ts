// T-548: a plugin that declares adapters. The manifest names only contract capabilities; the
// proxy forwards the adapter port to the plugin's adapter routes only, on the internal network
// Lavin's gateways join; a channel adapter may post to Lavin's plugin webhook path and nowhere
// else there, and cannot be installed without knowing that address.
import { describe, expect, it } from 'vitest';
import { renderOverride, requireChannelUrl } from './compose.ts';
import { manifestSchema } from './manifest.ts';
import { renderSquidConf } from './squid.ts';

const base = {
  schema: 1,
  id: 'acme.sms-gate',
  version: '1.0.0',
  name: 'SMS gate',
  publisher: 'acme',
  license: 'MIT',
  image: { digest: `sha256:${'a'.repeat(64)}` },
  sbom: { sha256: 'b'.repeat(64) },
};
const channel = manifestSchema.parse({
  ...base,
  adapters: { channel: { capabilities: ['text', 'webhook'] } },
});
const pbx = manifestSchema.parse({ ...base, adapters: { pbx: { capabilities: ['originate'] } } });
const context = {
  tenantId: '00000000-0000-4000-8000-000000000001',
  apiUrl: 'http://host.docker.internal:3001',
  issuer: 'http://host.docker.internal:8080/realms/lavin',
  channelUrl: 'http://host.docker.internal:3000/',
};
const access = (conf: string) => conf.split('\n').filter((line) => line.startsWith('http_access'));

describe('manifest adapters', () => {
  it('defaults to none and accepts only contract capabilities, once each', () => {
    expect(manifestSchema.parse(base).adapters).toEqual({});
    expect(pbx.adapters).toEqual({ pbx: { capabilities: ['originate'] } });
    for (const adapters of [
      { channel: { capabilities: ['channel_post'] } },
      { channel: { capabilities: ['text', 'text'] } },
      { channel: { capabilities: [] } },
      { pbx: { capabilities: ['monitor'] } },
      { ads: { capabilities: [] } },
      { channel: { capabilities: ['text'], url: 'http://x' } },
    ])
      expect(
        manifestSchema.safeParse({ ...base, adapters }).success,
        JSON.stringify(adapters),
      ).toBe(false);
  });
});

describe('adapter proxy', () => {
  it('forwards only adapter routes from the adapter port to the plugin, before other rules', () => {
    const conf = renderSquidConf({
      pluginId: pbx.id,
      egress: [],
      ui: false,
      ...context,
      adapters: pbx.adapters,
    });
    expect(conf).toContain(
      'http_port 3130 accel no-vhost defaultsite=plugin-acme--sms-gate name=adapter',
    );
    expect(conf).toContain(
      'cache_peer plugin-acme--sms-gate parent 8081 0 no-query no-digest originserver name=adapter_peer',
    );
    expect(conf).toContain('acl adapter_path urlpath_regex ^/adapter/v1/');
    expect(conf).toContain('cache_peer_access adapter_peer deny all');
    expect(access(conf).slice(0, 3)).toEqual([
      'http_access allow adapter adapter_path',
      'http_access deny adapter',
      'http_access allow !CONNECT lavin_0 lavin_0_port',
    ]);
    // A PBX adapter posts nothing to Lavin: no channel webhook target.
    expect(conf).not.toContain('lavin_2');
  });

  it("lets a channel adapter reach only Lavin's plugin webhook path on the channel ingress", () => {
    const conf = renderSquidConf({
      pluginId: channel.id,
      egress: [],
      ui: false,
      ...context,
      adapters: channel.adapters,
    });
    expect(conf).toContain('acl lavin_2_port port 3000');
    expect(conf).toContain(
      'acl lavin_2_path urlpath_regex ^/api/v1/channels/plugin/webhook/[A-Za-z0-9_-]+$',
    );
    expect(access(conf)).toContain('http_access allow !CONNECT lavin_2 lavin_2_port lavin_2_path');
    // Over https Squid sees only host and port (CONNECT): the path cannot be limited.
    const https = { ...context, channelUrl: 'https://channels.lavin.test' };
    const tunnelled = renderSquidConf({
      pluginId: channel.id,
      egress: [],
      ui: false,
      ...https,
      adapters: channel.adapters,
    });
    expect(access(tunnelled)).toContain('http_access allow CONNECT lavin_2 lavin_2_port');
    expect(tunnelled).not.toContain('lavin_2_path');
    const plain = renderSquidConf({ pluginId: base.id, egress: [], ui: false, ...context });
    expect(plain).not.toContain('name=adapter');
    expect(plain).not.toContain('lavin_2');
  });

  it('puts only the proxy on the adapter network and tells the plugin its port and webhook', () => {
    const plugins = [{ manifest: channel, image: 'lavin-plugin/x:1', uiPort: null }];
    const override = JSON.parse(renderOverride(plugins, context));
    const service = override.services['plugin-acme--sms-gate'];
    const proxy = override.services['plugin-acme--sms-gate-proxy'];
    expect(override.networks['plugin-adapters']).toEqual({
      name: 'lavin-plugin-adapters',
      internal: true,
    });
    expect(proxy.networks).toEqual(['plugin-acme--sms-gate', 'plugin-egress', 'plugin-adapters']);
    expect(service.networks).toEqual(['plugin-acme--sms-gate']);
    expect(service.environment).toMatchObject({
      LAVIN_ADAPTER_PORT: '8081',
      LAVIN_CHANNEL_WEBHOOK_URL: 'http://host.docker.internal:3000/api/v1/channels/plugin/webhook',
    });
    const none = JSON.parse(
      renderOverride([{ manifest: manifestSchema.parse(base), image: 'x', uiPort: null }], context),
    );
    expect(none.networks['plugin-adapters']).toBeUndefined();
    expect(none.services['plugin-acme--sms-gate'].environment.LAVIN_ADAPTER_PORT).toBeUndefined();
  });

  it('refuses a channel adapter without the channel ingress URL', () => {
    const { channelUrl: _unused, ...withoutChannel } = context;
    expect(() => requireChannelUrl(channel, withoutChannel)).toThrow(/CHANNEL_URL_REQUIRED/);
    expect(() => requireChannelUrl(pbx, withoutChannel)).not.toThrow();
    expect(() => requireChannelUrl(channel, context)).not.toThrow();
  });
});
