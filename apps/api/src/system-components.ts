// What the system status page checks (T-351), from this process's connections and configuration.
// Endpoints an admin can change in settings (AI gateway, Ollama, Jitsi, object storage, scanner)
// are read at each check, so the page follows the setting in force; `.env` is the fallback.
import type { EventBus } from '@lavin/events';
import { pingClamd, type FileConfig, type FileServices } from '@lavin/files';
import { readFileEndpoints, readIntegrationEndpoints, type Kek } from '@lavin/settings';
import type { Redis } from 'ioredis';
import type pg from 'pg';
import type { loadConfig } from './config.ts';
import { httpProbe, OFF, type Component, type Probe } from './modules/system/index.ts';

export interface SystemInput {
  config: ReturnType<typeof loadConfig>;
  pool: pg.Pool;
  kek: Kek;
  bus: EventBus;
  valkey: Redis;
  flowable: { engineVersion(): Promise<string> } | null;
  /** The running file services and the `.env` file configuration they fell back to. */
  files: { services: FileServices | null; boot: FileConfig | null };
}

const trim = (url: string) => url.replace(/\/+$/, '');
const under = (base: string | null | undefined, path: string) =>
  base ? `${trim(base)}${path}` : null;

function apps(input: SystemInput): Component[] {
  const { config, pool } = input;
  const settings = () => readIntegrationEndpoints(pool);
  const gateway = async () =>
    under((await settings()).aiGatewayUrl ?? config.aiGateway?.url, '/health/live');
  const ollama = async () =>
    under((await settings()).ollamaUrl ?? config.system.ollamaUrl, '/api/version');
  const jitsi = async () => (await settings()).jitsi?.publicUrl ?? config.jitsi?.publicUrl ?? null;
  return [
    { name: 'api', kind: 'app', probe: () => Promise.resolve(config.system.version) },
    { name: 'worker', kind: 'app', probe: httpProbe(async () => config.system.workerHealthUrl) },
    { name: 'ai_gateway', kind: 'gateway', probe: httpProbe(gateway) },
    { name: 'ollama', kind: 'engine', probe: httpProbe(ollama) },
    { name: 'jitsi', kind: 'engine', probe: httpProbe(jitsi, 'below_400') },
  ];
}

function engines(input: SystemInput): Component[] {
  const { config, pool, bus, valkey, flowable } = input;
  const postgres: Probe = async () => {
    const { rows } = await pool.query<{ server_version: string }>('SHOW server_version');
    return rows[0]?.server_version ?? null;
  };
  const nats: Probe = async () => {
    if (bus.connection.isClosed()) throw new Error('closed');
    await bus.connection.flush();
    return bus.connection.info?.version ?? null;
  };
  const cache: Probe = async () =>
    /(?:valkey|redis)_version:(\S+)/.exec(await valkey.info('server'))?.[1] ?? null;
  const issuer = async () => `${config.oidc.issuer}/.well-known/openid-configuration`;
  const corteza = async () => under(config.corteza?.baseUrl, '/healthcheck');
  return [
    { name: 'postgres', kind: 'engine', probe: postgres },
    { name: 'nats', kind: 'engine', probe: nats },
    { name: 'valkey', kind: 'engine', probe: cache },
    { name: 'keycloak', kind: 'engine', probe: httpProbe(issuer) },
    { name: 'flowable', kind: 'engine', probe: flowable ? () => flowable.engineVersion() : null },
    { name: 'corteza', kind: 'engine', probe: httpProbe(corteza) },
  ];
}

/** Object storage answers any HTTP request (an anonymous one is refused); clamd answers PING. */
function fileComponents(input: SystemInput): Component[] {
  const { services, boot } = input.files;
  const tenantId = input.config.tenantId;
  const active = async () =>
    tenantId ? await readFileEndpoints(input.pool, input.kek, tenantId) : null;
  const storage = async () =>
    services ? ((await active())?.store?.endpoint ?? boot?.store.endpoint ?? null) : null;
  const clamd = services?.clamd ?? null;
  const scanner: Probe = async () => {
    if (!clamd) return OFF;
    const address = clamd.current ? await clamd.current() : clamd;
    const reason = await pingClamd(address, 2_500);
    if (reason) throw new Error(reason);
    return null;
  };
  return [
    { name: 'object_storage', kind: 'engine', probe: httpProbe(storage, 'any') },
    { name: 'antivirus', kind: 'engine', probe: scanner },
  ];
}

export function systemComponents(input: SystemInput): Component[] {
  return [...apps(input), ...engines(input), ...fileComponents(input)];
}
