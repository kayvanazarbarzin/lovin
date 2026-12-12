// A polling job: runs `step` again at once while it reports more work, sleeps `idleMs` when idle
// and backs off with jitter after failures. `stop` lets the current step finish (graceful); `wake`
// ends a sleep early (no effect while a step runs). With `parallel`, a round that follows one which
// found work first asks how many steps to run side by side (T-529: the admin's worker concurrency,
// so a change applies on the next round without a restart); an idle job polls with one step. Steps
// must then claim their work with `SKIP LOCKED`.
import { backoffDelay, DEFAULT_BACKOFF, type BackoffOptions, type Running } from '@lavin/events';

export type Outcome = { ok: true } | { ok: false; error: unknown };

export interface LoopOptions {
  /** One unit of work; resolves true when more work is waiting. */
  step: () => Promise<boolean>;
  idleMs: number;
  /** Steps per round (at least 1); read before every round. */
  parallel?: () => Promise<number>;
  backoff?: BackoffOptions;
  report: (outcome: Outcome) => void;
}

function interruptibleSleep() {
  let wake: (() => void) | undefined;
  return {
    sleep: (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(() => wake?.(), ms);
        wake = () => {
          clearTimeout(timer);
          wake = undefined;
          resolve();
        };
      }),
    wake: () => wake?.(),
  };
}

async function widthOf(options: LoopOptions, busy: boolean) {
  if (!options.parallel || !busy) return 1;
  try {
    return Math.max(1, Math.floor(await options.parallel()));
  } catch {
    return 1; // an unreadable setting must not stop the job
  }
}

/** One round: `width` steps side by side; more work if any says so, the first failure throws. */
async function round(options: LoopOptions, busy: boolean) {
  const width = await widthOf(options, busy);
  if (width === 1) return options.step();
  const results = await Promise.allSettled(Array.from({ length: width }, () => options.step()));
  const failed = results.find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;
  return results.some((result) => result.status === 'fulfilled' && result.value);
}

export function startLoop(options: LoopOptions): Running & { wake(): void } {
  const timer = interruptibleSleep();
  let stopped = false;
  const loop = (async () => {
    let failures = 0;
    let more = false;
    while (!stopped) {
      try {
        more = await round(options, more);
        failures = 0;
        options.report({ ok: true });
      } catch (error) {
        more = false;
        failures++;
        options.report({ ok: false, error });
      }
      if (stopped) break;
      if (failures > 0)
        await timer.sleep(backoffDelay(failures, options.backoff ?? DEFAULT_BACKOFF));
      else if (!more) await timer.sleep(options.idleMs);
    }
  })();
  return {
    async stop() {
      stopped = true;
      timer.wake();
      await loop;
    },
    wake: () => timer.wake(),
  };
}
