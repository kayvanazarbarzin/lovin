// KPI-09 chaos run (T-418): one outage under traffic. The host stops a compose service (asked for
// through `act`); the driver then judges from inside the project: health turns down, the provider
// alert fires in Alertmanager and reaches the operations contact, and once the service is back
// everything waiting catches up within the limit. Times are seconds from the stop (alerting) or
// from the restart (recovery).
import { setTimeout as pause } from 'node:timers/promises';
import { alertActive, alertMailed } from './chaos-probes.ts';

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

export interface OutageResult {
  name: string;
  service: string;
  /** Stop → caught up (epoch ms): the traffic of this window is the outage's. */
  window: { from: number; to: number };
  healthDownS: number | null;
  alertFiredS: number | null;
  alertMailS: number | null;
  recoveryS: number | null;
  checks: Check[];
}

export type Action =
  | { action: 'stop' | 'kill' | 'start'; service: string }
  | { action: 'calls'; count: number; holdMs: number };
/** Runs on the host (chaos-cli.ts): stop/start a service, or SIPp calls to asterisk-a. */
export type Act = (action: Action) => void;

export interface Outage {
  name: string;
  service: string;
  /** `kill` (SIGKILL) for a crash or a cut link: nothing the service would say on shutdown arrives. */
  stop?: 'stop' | 'kill';
  /** The `provider` label of its LavinProviderDown alert. */
  provider: string;
  /** Before the stop, e.g. calls in progress. */
  prepare?: () => Promise<Check[]>;
  /** The service is gone, so what is requested next is requested during the outage. */
  gone?: () => Promise<boolean>;
  /** During the outage: the waiting sends, and the other channels at normal speed. */
  during: () => Promise<Check[]>;
  healthDown: () => Promise<boolean>;
  caughtUp: () => Promise<boolean>;
  after: () => Promise<Check[]>;
  /** The alert mail needs the stopped mail server: it can only arrive after the restart. */
  mailAfterRecovery?: boolean;
}

/** Health (the gateway's PBX status, or the channel health job, once a minute). */
export const DETECT_S = 120;
/** Detection, metric export and scrape, the rule's `for: 2m`, evaluation: well under this. */
export const ALERT_S = 360;
/** Breaker open period or PBX reconnect back-off, then the backlog. */
export const RECOVERY_S = 120;
/** Alertmanager retries a failed notification; the mail outage's alert mail comes after. */
const LATE_MAIL_S = 420;

/** Seconds from `from` until `read` holds, or null when it did not within `limitS` of `from`. */
export async function secondsUntil(from: number, limitS: number, read: () => Promise<boolean>) {
  while (Date.now() - from < limitS * 1000) {
    if (await read().catch(() => false)) return Math.round((Date.now() - from) / 100) / 10;
    await pause(500);
  }
  return null;
}

export function within(name: string, seconds: number | null, limitS: number): Check {
  return {
    name,
    ok: seconds !== null && seconds <= limitS,
    detail: seconds === null ? `not within ${limitS} s` : `${seconds} s (limit ${limitS} s)`,
  };
}

async function whileDown(outage: Outage, from: number) {
  if (outage.gone) await secondsUntil(from, 60, outage.gone);
  const checks = await outage.during();
  const healthDownS = await secondsUntil(from, DETECT_S, outage.healthDown);
  const alertFiredS = await secondsUntil(from, ALERT_S, () => alertActive(outage.provider));
  const alertMailS = outage.mailAfterRecovery
    ? null
    : await secondsUntil(from, ALERT_S + 60, () => alertMailed(outage.provider));
  return { checks, healthDownS, alertFiredS, alertMailS };
}

function alerting(outage: Outage, down: Awaited<ReturnType<typeof whileDown>>): Check[] {
  const mail = outage.mailAfterRecovery
    ? within('alert mail after the mail server is back', down.alertMailS, LATE_MAIL_S)
    : within('alert mailed to the operations contact', down.alertMailS, ALERT_S + 60);
  return [
    within('health turned down', down.healthDownS, DETECT_S),
    within('LavinProviderDown fired in Alertmanager', down.alertFiredS, ALERT_S),
    mail,
  ];
}

/** Stops the service, judges the outage, starts it again (also when a step throws). */
export async function runOutage(outage: Outage, act: Act): Promise<OutageResult> {
  const checks = (await outage.prepare?.()) ?? [];
  const from = Date.now();
  act({ action: outage.stop ?? 'stop', service: outage.service });
  let restarted = false;
  try {
    const down = await whileDown(outage, from);
    const back = Date.now();
    act({ action: 'start', service: outage.service });
    restarted = true;
    const recoveryS = await secondsUntil(back, RECOVERY_S * 2, outage.caughtUp);
    const to = Date.now();
    checks.push(...down.checks, ...(await outage.after()));
    if (outage.mailAfterRecovery)
      down.alertMailS = await secondsUntil(back, LATE_MAIL_S, () => alertMailed(outage.provider));
    checks.push(
      ...alerting(outage, down),
      within('caught up after the restart', recoveryS, RECOVERY_S),
    );
    const { healthDownS, alertFiredS, alertMailS } = down;
    const window = { from, to };
    return {
      name: outage.name,
      service: outage.service,
      window,
      healthDownS,
      alertFiredS,
      alertMailS,
      recoveryS,
      checks,
    };
  } finally {
    if (!restarted) act({ action: 'start', service: outage.service });
  }
}
