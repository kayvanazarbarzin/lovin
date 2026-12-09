// A polling job: runs `step` again at once while it reports more work, sleeps `idleMs` when idle
// and backs off with jitter after failures. `stop` lets the current step finish (graceful); `wake`
// ends a sleep early (no effect while a step runs).
import { backoffDelay, DEFAULT_BACKOFF, type BackoffOptions, type Running } from '@lavin/events';

export type Outcome = { ok: true } | { ok: false; error: unknown };

export interface LoopOptions {
  /** One unit of work; resolves true when more work is waiting. */
  step: () => Promise<boolean>;
  idleMs: number;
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

export function startLoop(options: LoopOptions): Running & { wake(): void } {
  const timer = interruptibleSleep();
  let stopped = false;
  const loop = (async () => {
    let failures = 0;
    while (!stopped) {
      let more = false;
      try {
        more = await options.step();
        failures = 0;
        options.report({ ok: true });
      } catch (error) {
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
