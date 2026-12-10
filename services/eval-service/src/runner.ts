// The EVAL runner (ADR-009 §2, T-405): one item per step — sweep (abandoned items, finished runs,
// budgets), claim, work with a renewed lease, store. A step reports whether more work may wait, so
// the loop runs again at once; an idle runner polls every `pollMs`. `stop` lets the current item
// finish; a hard kill is safe too (the item's lease runs out and another step redoes it once).
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { ApiClient } from './api-chat.ts';
import { finishItem } from './finish.ts';
import type { GatewayClient } from './gateway.ts';
import { claim, renewLease, sweep, type Claimed } from './queue.ts';
import { loadWork, processItem, type ItemResult } from './work.ts';

export interface RunnerDeps {
  pool: pg.Pool;
  api: ApiClient | null;
  gateway: GatewayClient;
  leaseSeconds: number;
}

export type StepOutcome = 'idle' | 'finished' | 'lease_lost';

async function work(deps: RunnerDeps, item: Claimed): Promise<ItemResult | undefined> {
  const loaded = await loadWork(deps.pool, item.id);
  if (!loaded) return undefined;
  // Renew at a third of the lease so a slow judge never lets the lease run out under us.
  const timer = setInterval(
    () => void renewLease(deps.pool, item, deps.leaseSeconds).catch(() => undefined),
    (deps.leaseSeconds * 1000) / 3,
  );
  try {
    return await processItem(loaded, { runId: item.run_id, api: deps.api, gateway: deps.gateway });
  } finally {
    clearInterval(timer);
  }
}

export async function runnerStep(deps: RunnerDeps): Promise<StepOutcome> {
  const correlationId = randomUUID();
  await sweep(deps.pool, correlationId);
  const item = await claim(deps.pool, { leaseSeconds: deps.leaseSeconds, correlationId });
  if (!item) return 'idle';
  const result = await work(deps, item);
  if (!result) return 'lease_lost';
  return (await finishItem(deps.pool, item, result)) ? 'finished' : 'lease_lost';
}

export function startRunner(deps: RunnerDeps & { pollMs: number; onError: (e: unknown) => void }) {
  let stopped = false;
  let wake: (() => void) | undefined;
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  const loop = (async () => {
    while (!stopped) {
      let outcome: StepOutcome | 'error' = 'error';
      try {
        outcome = await runnerStep(deps);
      } catch (error) {
        deps.onError(error);
      }
      if (!stopped && outcome !== 'finished')
        await sleep(outcome === 'error' ? deps.pollMs * 4 : deps.pollMs);
    }
  })();
  return {
    wake: () => wake?.(),
    async stop() {
      stopped = true;
      wake?.();
      await loop;
    },
  };
}
