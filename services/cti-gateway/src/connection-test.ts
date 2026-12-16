// PBX connection test (T-219, AT-14): log in with each AMI account of a connection version and
// Ping. The events account is required; the control account is checked only when the version has
// one. Results carry AMI error texts (no credential values) and the events round trip in ms.
// A Grandstream UCM (T-530) is checked the same way on its HTTPS API: login, `ping`, logout.
import { readSecret, type Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import { amiOnce, type AmiEndpoint } from './ami-client.ts';
import { ucmOnce } from './ucm-api.ts';

export interface ConnectionCheck {
  name: 'events_login' | 'control_login';
  ok: boolean;
  detail?: string;
}

export interface ConnectionTestResult {
  ok: boolean;
  latency_ms: number;
  checks: ConnectionCheck[];
}

export interface AmiTarget {
  tenant_id: string;
  host: string;
  port: number;
  tls: boolean;
  /** `asterisk_ami` when absent. */
  driver?: string | undefined;
}

/** AMI credentials are stored as JSON `{"username","secret"}` in conf.secret_ref. */
export async function amiEndpoint(
  store: { pool: Pool; kek: Kek },
  target: AmiTarget,
  name: string,
): Promise<AmiEndpoint> {
  const address = { tenantId: target.tenant_id, name };
  const parsed: unknown = JSON.parse((await readSecret(store.pool, store.kek, address)) ?? 'null');
  const { username, secret } = (parsed ?? {}) as { username?: unknown; secret?: unknown };
  if (typeof username !== 'string' || typeof secret !== 'string') {
    throw new Error(`secret ${name} must be JSON {"username","secret"}`);
  }
  const { host, port, tls } = target;
  return { host, port, tls, username, secret };
}

async function check(
  store: { pool: Pool; kek: Kek },
  input: { target: AmiTarget; secret: string; name: ConnectionCheck['name'] },
) {
  const started = performance.now();
  try {
    const endpoint = await amiEndpoint(store, input.target, input.secret);
    if (input.target.driver === 'grandstream_ucm') await ucmOnce(endpoint, 'ping');
    else await amiOnce(endpoint, { Action: 'Ping' }, 5_000);
    return { check: { name: input.name, ok: true }, ms: performance.now() - started };
  } catch (error) {
    const detail = (error instanceof Error ? error.message : 'failed').slice(0, 200);
    return { check: { name: input.name, ok: false, detail }, ms: performance.now() - started };
  }
}

export async function testConnectionVersion(
  store: { pool: Pool; kek: Kek },
  version: AmiTarget & { events_secret: string; control_secret: string | null },
): Promise<ConnectionTestResult> {
  const target = version;
  const events = await check(store, {
    target,
    secret: version.events_secret,
    name: 'events_login',
  });
  const checks: ConnectionCheck[] = [events.check];
  if (version.control_secret) {
    const secret = version.control_secret;
    checks.push((await check(store, { target, secret, name: 'control_login' })).check);
  }
  return {
    ok: checks.every((item) => item.ok),
    latency_ms: Math.round(events.ms),
    checks,
  };
}
