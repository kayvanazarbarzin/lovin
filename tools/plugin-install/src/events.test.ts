// T-546: a plugin that subscribes to events. The manifest names catalogue events only, each with
// its view permission; the proxy forwards `POST /events/v1` from the adapter port (and nothing
// else for an events-only plugin), on the internal network the worker joins.
import { describe, expect, it } from 'vitest';
import { ADAPTER_NETWORK, ADAPTER_NETWORK_NAME, renderOverride } from './compose.ts';
import { manifestSchema } from './manifest.ts';
import { renderSquidConf } from './squid.ts';

const base = {
  schema: 1,
  id: 'acme.case-mirror',
  version: '1.0.0',
  name: 'Case mirror',
  publisher: 'acme',
  license: 'MIT',
  image: { digest: `sha256:${'a'.repeat(64)}` },
  sbom: { sha256: 'b'.repeat(64) },
};
const subscriber = manifestSchema.parse({
  ...base,
  permissions: ['support.case.view'],
  events: ['case.created.v1', 'case.closed.v1'],
});
const context = {
  tenantId: '00000000-0000-4000-8000-000000000001',
  apiUrl: 'http://host.docker.internal:3001',
  issuer: 'http://host.docker.internal:8080/realms/lavin',
};
const lines = (conf: string, prefix: string) =>
  conf.split('\n').filter((line) => line.startsWith(prefix));

describe('manifest events', () => {
  it('accepts catalogue events whose view permission the plugin asks for', () => {
    expect(subscriber.events).toEqual(['case.created.v1', 'case.closed.v1']);
    expect(manifestSchema.parse(base).events).toEqual([]);
  });

  it('refuses an unknown event, a repeated one, or one without its view permission', () => {
    const permissions = ['support.case.view'];
    for (const events of [
      ['case.deleted.v1'],
      ['plugin.enabled.v1'],
      ['case.created.v1', 'case.created.v1'],
    ])
      expect(manifestSchema.safeParse({ ...base, permissions, events }).success).toBe(false);
    const withoutView = { ...base, permissions: ['crm.lead.view'], events: ['case.created.v1'] };
    expect(manifestSchema.safeParse(withoutView).success).toBe(false);
  });
});

describe('event delivery path', () => {
  const input = { pluginId: subscriber.id, egress: [], ui: false, ...context };

  it('forwards only POST /events/v1 for an events-only plugin', () => {
    const conf = renderSquidConf({ ...input, events: true });
    expect(conf).toContain('http_port 3130 accel no-vhost defaultsite=plugin-acme--case-mirror');
    expect(lines(conf, 'acl adapter_path')).toEqual([
      'acl adapter_path urlpath_regex ^/events/v1$',
    ]);
    expect(lines(conf, 'http_access').slice(0, 2)).toEqual([
      'http_access allow adapter adapter_path',
      'http_access deny adapter',
    ]);
  });

  it('forwards adapter routes and events when the plugin has both', () => {
    const adapters = { pbx: { capabilities: ['originate' as const] } };
    const conf = renderSquidConf({ ...input, adapters, events: true });
    expect(lines(conf, 'acl adapter_path')).toEqual([
      'acl adapter_path urlpath_regex ^/adapter/v1/ ^/events/v1$',
    ]);
  });

  it('opens no adapter port without adapters or events', () => {
    expect(renderSquidConf({ ...input, events: false })).not.toContain('3130');
  });

  it('puts the proxy of an events-only plugin on the adapter network', () => {
    const override = JSON.parse(
      renderOverride(
        [{ manifest: subscriber, image: 'lavin-plugin/acme.case-mirror:1.0.0', uiPort: null }],
        context,
      ),
    ) as {
      services: Record<string, { networks: string[]; environment?: Record<string, string> }>;
      networks: Record<string, { name?: string }>;
    };
    expect(override.services['plugin-acme--case-mirror-proxy']?.networks).toContain(
      ADAPTER_NETWORK,
    );
    expect(override.services['plugin-acme--case-mirror']?.environment?.['LAVIN_ADAPTER_PORT']).toBe(
      '8081',
    );
    expect(override.networks[ADAPTER_NETWORK]?.name).toBe(ADAPTER_NETWORK_NAME);
  });
});
