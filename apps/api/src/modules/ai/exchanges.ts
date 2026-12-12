// Production exchanges (T-524): the question and answer the AI gateway keeps for a production call
// while `feature.eval.production` is on. They are unredacted, so each is read once by the EVAL
// sampler and deleted in the same transaction, sampled or not. A concurrent reader waits on the
// deleted rows and then skips them, so each exchange is returned once (no UPDATE right is needed).
import type { ClientBase } from 'pg';

export interface Exchange {
  trace_id: string;
  question: string;
  answer: string;
  purpose: string | null;
  channel: string;
  team_id: string | null;
  model_version: string;
  prompt_version_id: string | null;
  answered_at: Date;
}

/** Up to `limit` of the tenant's oldest exchanges, deleted as they are read. */
export async function takeExchanges(tx: ClientBase, input: { tenantId: string; limit: number }) {
  const { rows } = await tx.query<Exchange>(
    `WITH taken AS (
       DELETE FROM aiml.trace_exchange WHERE trace_id IN (
         SELECT trace_id FROM aiml.trace_exchange WHERE tenant_id = $1
          ORDER BY created_at LIMIT $2)
       RETURNING trace_id, question, answer)
     SELECT k.trace_id, k.question, k.answer, t.purpose, t.channel, t.team_id, t.model_version,
            t.prompt_version_id, t.created_at AS answered_at
       FROM taken k JOIN aiml.response_trace t ON t.id = k.trace_id
      ORDER BY t.created_at`,
    [input.tenantId, input.limit],
  );
  return rows;
}

/** Deletes every kept exchange of the tenant (production evaluation is off). */
export async function dropExchanges(db: ClientBase, tenantId: string) {
  await db.query('DELETE FROM aiml.trace_exchange WHERE tenant_id = $1', [tenantId]);
}
