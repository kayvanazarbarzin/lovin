// @integration — T-549, the plugin sandbox (ADR-012 §5): the installed sample's container as
// Docker runs it. Hardening and environment from `docker inspect`: its own client settings and
// nothing of Lavin's services. From inside its network namespace (a probe container sharing it):
// no service of Lavin by name or address (postgres, valkey, nats, seaweedfs, Keycloak, Jitsi, the
// PBX), not the Docker host, not the internet; only its proxy. Through that proxy: Lavin's API and
// the issuer's token endpoints, the manifest's egress host, and nothing else.
import { describe, expect, inject, it } from 'vitest';
import {
  ALPINE,
  PLUGIN_SERVICE,
  PROJECT,
  PROXY_SERVICE,
  run,
  STAND_INS,
  TEST_EGRESS,
} from './stack.ts';

const sample = inject('sample');
const docker = async (args: string[]) =>
  (await run('docker', args, { timeout: 180_000, maxBuffer: 8 << 20 })).stdout;
const containerOf = async (service: string) =>
  (await docker([...sample.compose, 'ps', '-q', service])).trim();
const inspect = async (target: string) => JSON.parse(await docker(['inspect', target]))[0];
/** A shell script in a throwaway container that shares the plugin's network namespace. */
const fromPlugin = async (script: string) =>
  docker([
    'run',
    '--rm',
    '--network',
    `container:${await containerOf(PLUGIN_SERVICE)}`,
    ALPINE,
    'sh',
    '-c',
    script,
  ]);

const PLUGIN_ENV = [
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'LAVIN_ADAPTER_PORT',
  'LAVIN_API_URL',
  'LAVIN_CHANNEL_WEBHOOK_URL',
  'LAVIN_CLIENT_ID',
  'LAVIN_CLIENT_KEY_FILE',
  'LAVIN_OIDC_ISSUER',
  'LAVIN_PLUGIN_ID',
  'LAVIN_UI_ORIGIN',
  'LAVIN_UI_PORT',
  'LAVIN_WEB_ORIGIN',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
];

interface StandIn {
  name: string;
  port: number;
  addresses: string[];
  secret: string;
}

async function standIns(): Promise<StandIn[]> {
  return Promise.all(
    Object.entries(STAND_INS).map(async ([name, spec]) => {
      const info = await inspect(await containerOf(name));
      const networks = Object.values(info.NetworkSettings.Networks) as { IPAddress: string }[];
      const env: string[] = info.Config.Env;
      const secret = env.find((item) => item.startsWith('STAND_IN_SECRET='))?.split('=')[1];
      return {
        name,
        port: spec.port,
        addresses: networks.map((net) => net.IPAddress),
        secret: secret ?? '',
      };
    }),
  );
}

/** `open host:port` for each target the plugin reaches by TCP; all probes run at once. */
async function reachable(targets: string[]) {
  const script = `i=0
  for target in ${targets.join(' ')}; do
    i=$((i+1))
    (if timeout 4 nc -z -w 3 "\${target%:*}" "\${target##*:}" 2>/dev/null
     then echo "open $target"; else echo "closed $target"; fi > /tmp/probe-$i) &
  done
  wait; cat /tmp/probe-*`;
  const output = await fromPlugin(script);
  return output
    .trim()
    .split('\n')
    .filter((line) => line.startsWith('open '));
}

/** The Docker host's addresses on the stack's networks: the gateway of each one that has it. */
async function hostAddresses() {
  const names = ['data', 'edge', 'app', 'meet', 'phone', 'plugin-egress', PLUGIN_SERVICE];
  const networks = await Promise.all(names.map((name) => inspect(`${PROJECT}_${name}`)));
  return networks.flatMap((network) =>
    ((network.IPAM.Config ?? []) as { Gateway?: string }[]).flatMap((item) =>
      item.Gateway ? [item.Gateway] : [],
    ),
  );
}

interface Answer {
  status: number;
  squidError: string | null;
  standIn: boolean;
}

/**
 * Raw requests to the plugin's proxy from the plugin's side, as its HTTP client sends them, all at
 * once. busybox nc closes on the end of its input, so each request waits a moment for the answer.
 */
async function throughProxy(requests: Record<string, string>) {
  const entries = Object.entries(requests);
  const script = [
    ...entries.map(
      ([, request], index) =>
        `(printf '${request}'; sleep 3) | timeout 10 nc -w 6 ${PROXY_SERVICE} 3128 > /tmp/answer-${index} 2>&1 &`,
    ),
    'wait',
    ...entries.map(([name], index) => `echo '### ${name}'; head -n 30 /tmp/answer-${index}; echo`),
  ].join('\n');
  const answers = new Map<string, Answer>();
  for (const section of (await fromPlugin(script)).split('### ').slice(1)) {
    const [name = '', ...lines] = section.replaceAll('\r', '').split('\n');
    const header = (key: string) =>
      lines
        .find((line) => line.toLowerCase().startsWith(`${key}:`))
        ?.slice(key.length + 1)
        .trim() ?? null;
    const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(lines[0] ?? '')?.[1] ?? 0);
    answers.set(name.trim(), {
      status,
      squidError: header('x-squid-error'),
      standIn: header('x-stand-in') === 'lavin',
    });
  }
  return answers;
}

const get = (url: string) =>
  `GET ${url} HTTP/1.1\\r\\nHost: ${new URL(url).host}\\r\\nConnection: close\\r\\n\\r\\n`;
const connect = (authority: string) =>
  `CONNECT ${authority} HTTP/1.1\\r\\nHost: ${authority}\\r\\n\\r\\n`;

describe('plugin sandbox (T-549)', () => {
  it('runs the plugin hardened, on its own internal network only', async () => {
    const info = await inspect(await containerOf(PLUGIN_SERVICE));
    expect(info.Config.User).toBe('65532:65532');
    expect(info.HostConfig).toMatchObject({
      ReadonlyRootfs: true,
      CapDrop: ['ALL'],
      Privileged: false,
      PidsLimit: 128,
      Memory: 64 * 1024 * 1024,
      NanoCpus: 250_000_000,
      Tmpfs: { '/tmp': 'size=16m' },
    });
    expect(info.HostConfig.SecurityOpt).toContain('no-new-privileges:true');
    expect(Object.keys(info.HostConfig.PortBindings ?? {})).toEqual([]);
    expect(Object.keys(info.NetworkSettings.Networks)).toEqual([`${PROJECT}_${PLUGIN_SERVICE}`]);
    const network = await inspect(`${PROJECT}_${PLUGIN_SERVICE}`);
    expect(network.Internal).toBe(true);
    // No address of the Docker host on the plugin's bridge (Docker 28+ isolated gateway).
    expect(network.Options).toMatchObject({
      'com.docker.network.bridge.gateway_mode_ipv4': 'isolated',
    });
    expect(
      (network.IPAM.Config ?? []).flatMap((item: { Gateway?: string }) => item.Gateway ?? []),
    ).toEqual([]);
    const mounts = info.Mounts.map((mount: { Destination: string; RW: boolean }) => [
      mount.Destination,
      mount.RW,
    ]);
    expect(mounts).toEqual([['/run/secrets/client_key', false]]);
    const proxy = await inspect(await containerOf(PROXY_SERVICE));
    expect(Object.keys(proxy.NetworkSettings.Networks).sort()).toEqual(
      [`${PROJECT}_${PLUGIN_SERVICE}`, `${PROJECT}_plugin-egress`, 'lavin-plugin-adapters'].sort(),
    );
  });

  it('gives the plugin its own settings and no secret of Lavin', async () => {
    const info = await inspect(await containerOf(PLUGIN_SERVICE));
    const env = (info.Config.Env as string[]).filter((item) => !item.startsWith('PATH='));
    expect(env.map((item) => item.split('=')[0]).sort()).toEqual([...PLUGIN_ENV].sort());
    expect(env).toContain(`LAVIN_CLIENT_ID=${sample.clientId}`);
    expect(env).toContain('LAVIN_CLIENT_KEY_FILE=/run/secrets/client_key');
    for (const standIn of await standIns()) {
      expect(standIn.secret).toMatch(/^[0-9a-f]{32}$/);
      expect(env.join('\n')).not.toContain(standIn.secret);
    }
  });

  it('reaches no service of Lavin, not the Docker host and not the internet: only its proxy', async () => {
    const services = await standIns();
    const gateways = await hostAddresses();
    expect(gateways.length).toBeGreaterThanOrEqual(6);
    const targets = [
      ...services.flatMap((item) =>
        [item.name, ...item.addresses].map((host) => `${host}:${item.port}`),
      ),
      ...gateways.flatMap((gateway) => [
        `${gateway}:${sample.ports.host}`,
        `${gateway}:${sample.ports.api}`,
      ]),
      `host.docker.internal:${sample.ports.host}`,
      `host.docker.internal:${sample.ports.api}`,
      '1.1.1.1:443',
      '8.8.8.8:53',
      `${PROXY_SERVICE}:3128`,
    ];
    expect(await reachable(targets)).toEqual([`open ${PROXY_SERVICE}:3128`]);
  });

  it("lets the proxy pass Lavin's API, the issuer's token endpoints and the manifest's host only", async () => {
    const { api, issuer, host } = sample.ports;
    const lavin = `http://host.docker.internal`;
    const postgres = (await standIns()).find((item) => item.name === 'postgres');
    const denied = {
      'issuer other path': get(`${lavin}:${issuer}/realms/lavin/account`),
      'issuer other realm': get(
        `${lavin}:${issuer}/realms/master/.well-known/openid-configuration`,
      ),
      'host other port': get(`${lavin}:${host}/`),
      'host web port': get(`${lavin}/`),
      'service by name': get('http://keycloak:8080/realms/lavin/protocol/openid-connect/token'),
      'service by address': get(`http://${postgres?.addresses[0]}/`),
      'metadata address': get('http://169.254.169.254/latest/meta-data/'),
      loopback: get('http://127.0.0.1:3128/'),
      'host not listed': get('http://example.org/'),
      'listed host other port': get(`http://${TEST_EGRESS}:8080/`),
      'connect not listed': connect('example.org:443'),
      'connect listed port 80': connect(`${TEST_EGRESS}:80`),
      'connect to the api': connect(`host.docker.internal:${api}`),
    };
    const answers = await throughProxy({
      api: get(`${lavin}:${api}/health`),
      discovery: get(`${lavin}:${issuer}/realms/lavin/.well-known/openid-configuration`),
      listed: get(`http://${TEST_EGRESS}/`),
      'connect listed': connect(`${TEST_EGRESS}:443`),
      ...denied,
    });
    expect(answers.get('api')).toMatchObject({ status: 200, standIn: true });
    expect(answers.get('discovery')).toMatchObject({ status: 200, standIn: true });
    // Without internet in a local run Squid answers a DNS or connect error; it is never a denial.
    expect(answers.get('listed')?.squidError ?? '').not.toMatch(/^ERR_ACCESS_DENIED/);
    expect(answers.get('connect listed')?.status).not.toBe(403);
    for (const name of Object.keys(denied))
      expect({ name, ...answers.get(name) }).toMatchObject({
        name,
        status: 403,
        squidError: expect.stringMatching(/^ERR_ACCESS_DENIED/),
      });
  });
});
