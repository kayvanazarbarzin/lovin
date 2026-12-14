// Connection test of a plugin adapter (T-551): `GET /health`, then `GET /capabilities`, both signed
// with the account's (channel) or the events (PBX) secret. Every capability the signed manifest
// declares must be offered; the verified ones are what the manifest declares and the answer offers.
// A check's `detail` is a fixed word the admin screens translate, never the plugin's own text:
// unreachable · refused (401/403, e.g. a wrong secret) · failed (another error status) · invalid
// (not the contract's JSON) · down (`up: false`) · `missing:<a>,<b>` (declared, not offered).
import { ADAPTER_ROUTES, AdapterError, callAdapter, type AdapterTarget } from './plugin-adapter.ts';

export type AdapterKind = 'channel' | 'pbx';

export interface ProbeCheck {
  name: 'plugin.health' | 'plugin.capabilities';
  ok: boolean;
  detail?: string;
}

export interface AdapterProbe {
  ok: boolean;
  latency_ms: number;
  checks: ProbeCheck[];
  /** Declared and offered; empty when a check failed before `/capabilities` answered. */
  verified: string[];
}

class InvalidAnswer extends Error {}

function failure(error: unknown): string {
  if (!(error instanceof AdapterError)) return 'invalid';
  if (error.status === null) return 'unreachable';
  if (error.status === 401 || error.status === 403) return 'refused';
  return error.status >= 200 && error.status < 300 ? 'invalid' : 'failed';
}

const field = (answer: unknown, name: string): unknown =>
  answer !== null && typeof answer === 'object' ? (answer as Record<string, unknown>)[name] : null;

async function health(target: AdapterTarget): Promise<ProbeCheck> {
  const name = 'plugin.health';
  try {
    const up = field(await callAdapter(target, { route: ADAPTER_ROUTES.health }), 'up');
    if (typeof up !== 'boolean') throw new InvalidAnswer();
    return up ? { name, ok: true } : { name, ok: false, detail: 'down' };
  } catch (error) {
    return { name, ok: false, detail: failure(error) };
  }
}

/** The capabilities the plugin offers for `kind`; a missing list = none. */
async function offered(target: AdapterTarget, kind: AdapterKind) {
  const list = field(await callAdapter(target, { route: ADAPTER_ROUTES.capabilities }), kind);
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.some((item) => typeof item !== 'string'))
    throw new InvalidAnswer();
  return list as string[];
}

export async function probeAdapter(
  target: AdapterTarget,
  input: { kind: AdapterKind; declared: readonly string[] },
): Promise<AdapterProbe> {
  const started = Date.now();
  const checks = [await health(target)];
  const latency_ms = Date.now() - started;
  if (!checks[0]?.ok) return { ok: false, latency_ms, checks, verified: [] };
  const name = 'plugin.capabilities';
  try {
    const answer = await offered(target, input.kind);
    const verified = input.declared.filter((capability) => answer.includes(capability));
    const missing = input.declared.filter((capability) => !answer.includes(capability));
    const ok = missing.length === 0;
    checks.push(ok ? { name, ok } : { name, ok, detail: `missing:${missing.join(',')}` });
    return { ok, latency_ms, checks, verified };
  } catch (error) {
    checks.push({ name, ok: false, detail: failure(error) });
    return { ok: false, latency_ms, checks, verified: [] };
  }
}
