// Stores one item's result (ADR-009 §2, T-405): the item's status, answer, checks and score, its
// judgements and the run's token count in one transaction, and only while the runner still holds
// the item's lease. A runner that lost its lease (it was too slow, or presumed dead and the item
// was claimed again) writes nothing, so each item finishes once per round.
import type pg from 'pg';
import { transaction } from './db.ts';
import type { Claimed } from './queue.ts';
import type { ItemResult } from './work.ts';

const INSERT_JUDGEMENTS = `INSERT INTO eval.judgement (tenant_id, run_item_id, round, judge, status,
    score, reason, flags, error_code, output, trace_id, model_version, prompt_version, tokens)
  SELECT $1, $2, $3, j.judge, j.status, j.score, j.reason, coalesce(j.flags, '{}'), j.code,
         j.output, j."traceId", j."modelVersion", j."promptVersion", coalesce(j.tokens, 0)
    FROM jsonb_to_recordset($4::jsonb) AS j(judge text, status text, score smallint, reason text,
         flags text[], code text, output text, "traceId" uuid, "modelVersion" text,
         "promptVersion" int, tokens int)`;

/** True when the result was stored; false when the lease was lost and nothing was written. */
export function finishItem(pool: pg.Pool, item: Claimed, result: ItemResult) {
  return transaction(pool, async (tx) => {
    const latency = result.answer ? result.answer.latencyMs : null;
    const { rowCount } = await tx.query(
      `UPDATE eval.run_item SET status = $3, answer = $4, checks = $5, outcome = $6, score = $7,
              critical = $8, error_code = $9, tokens = $10, latency_ms = $11, finished_at = now(),
              lease_id = NULL, lease_until = NULL
        WHERE id = $1 AND lease_id = $2 AND status = 'running'`,
      [
        item.id,
        item.lease_id,
        result.status,
        result.answer && JSON.stringify(result.answer),
        JSON.stringify(result.checks),
        result.score?.outcome ?? 'error',
        result.score?.score ?? null,
        result.score?.critical ?? [],
        result.errorCode,
        result.tokens,
        latency,
      ],
    );
    if (rowCount !== 1) return false;
    const judgements = JSON.stringify(result.judgements);
    await tx.query(INSERT_JUDGEMENTS, [item.tenant_id, item.id, item.round, judgements]);
    await tx.query(
      'UPDATE eval.run SET tokens_used = tokens_used + $2, updated_at = now() WHERE id = $1',
      [item.run_id, result.tokens],
    );
    return true;
  });
}
