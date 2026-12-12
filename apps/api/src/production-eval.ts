// The production evaluation job (T-524, PRD EVL-008), run by apps/worker. It joins the ai module
// (the exchanges the gateway keeps) and the eval module (samples, runs), so it lives outside both.
// Each step: with `feature.eval.production` off, every kept exchange is deleted; otherwise a batch
// of exchanges is read once, sampled by `eval.production_sampling` and deleted in one transaction,
// and once the backlog is read, the production suite's next run starts when it is due.
import { isFeatureEnabled, readProductionSampling } from '@lavin/settings';
import type { Pool } from 'pg';
import { transaction } from './db.ts';
import { dropExchanges, takeExchanges } from './modules/ai/index.ts';
import { PRODUCTION_FEATURE, sampleExchanges, startProductionRun } from './modules/eval/index.ts';

export interface ProductionEvalDeps {
  pool: Pool;
  tenantId: string;
  /** Sampling draws (tests pass a seeded one); `Math.random` otherwise. */
  random?: () => number;
}

export const EXCHANGE_BATCH = 500;

/** The production suite is configured but its run cannot start (unknown suite, owner rights …). */
export class ProductionEvalError extends Error {}

/** One step of the worker loop; true while exchanges are left to read. */
export async function runProductionEval(deps: ProductionEvalDeps): Promise<boolean> {
  const { pool, tenantId } = deps;
  if (!(await isFeatureEnabled(pool, tenantId, PRODUCTION_FEATURE))) {
    await transaction(pool, (tx) => dropExchanges(tx, tenantId));
    return false;
  }
  const policy = await readProductionSampling(pool, tenantId);
  const read = await transaction(pool, async (tx) => {
    const exchanges = await takeExchanges(tx, { tenantId, limit: EXCHANGE_BATCH });
    const random = deps.random ?? Math.random;
    await sampleExchanges(tx, { tenantId, rules: policy.rules, random }, exchanges);
    return exchanges.length;
  });
  if (read === EXCHANGE_BATCH) return true;
  const suiteKey = policy.suite_key;
  if (!suiteKey) return false;
  const started = await transaction(pool, (tx) =>
    startProductionRun(tx, { tenantId, suiteKey, everyHours: policy.run_every_hours }),
  );
  if (started && 'code' in started)
    throw new ProductionEvalError(`production run not started: ${started.code}`);
  return false;
}
