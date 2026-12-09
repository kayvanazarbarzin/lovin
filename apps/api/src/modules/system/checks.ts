// Component checks of the system status page (T-351). A check resolves to the component's version
// (null when it does not report one), to OFF when nothing names the component, or throws when it
// is down; a component without a check is not configured (`off`). Each check has a short timeout.
export type ComponentKind = 'app' | 'gateway' | 'engine';
export const OFF = Symbol('off');
export type Probe = () => Promise<string | null | typeof OFF>;

export interface Component {
  name: string;
  kind: ComponentKind;
  /** null: not configured in this installation. */
  probe: Probe | null;
}

export interface ComponentStatus {
  name: string;
  kind: ComponentKind;
  status: 'up' | 'down' | 'off';
  version: string | null;
}

const TIMEOUT_MS = 3_000;

/** Which HTTP answers count as up: 2xx, below 400, or any answer at all. */
export type Accept = 'ok' | 'below_400' | 'any';

const accepts: Record<Accept, (status: number) => boolean> = {
  ok: (status) => status >= 200 && status < 300,
  below_400: (status) => status < 400,
  any: () => true,
};

/**
 * GET `url()` must answer as `accept` says (default 2xx); a JSON `version` field is the version.
 * A null URL means the component is not configured.
 */
export function httpProbe(url: () => Promise<string | null>, accept: Accept = 'ok'): Probe {
  return async () => {
    const target = await url();
    if (!target) return OFF;
    const response = await fetch(target, {
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!accepts[accept](response.status)) throw new Error(`status ${response.status}`);
    const body = (await response.json().catch(() => null)) as { version?: unknown } | null;
    return typeof body?.version === 'string' ? body.version : null;
  };
}

async function settle(component: Component): Promise<ComponentStatus> {
  const { name, kind, probe } = component;
  if (!probe) return { name, kind, status: 'off', version: null };
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS);
  });
  try {
    const version = await Promise.race([probe(), timeout]);
    if (version === OFF) return { name, kind, status: 'off', version: null };
    return { name, kind, status: 'up', version };
  } catch {
    return { name, kind, status: 'down', version: null };
  } finally {
    clearTimeout(timer);
  }
}

/** Every component's state, checked in parallel. */
export function checkComponents(components: readonly Component[]): Promise<ComponentStatus[]> {
  return Promise.all(components.map(settle));
}
