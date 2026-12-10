// Content cards for the transition writes of the load run (T-415) and the KPI-03 measurement. Each
// seeded draft cycles through BPM-CONTENT-01: its review card is sent back for rework (with a
// reason) and its rework card resubmitted, so every accepted move makes Flowable create the next
// user task, which the worker projects onto the board. KPI-03 = move accepted by the API → next
// card in `task.task` (engine event, relay, NATS and projector on the way), read every 250 ms.
import type pg from 'pg';

export interface Card {
  id: string;
  version: number;
  step: 'review' | 'revise';
}

interface Draft {
  instance: string;
  card: Card | null;
  /** The card the draft had when it was last moved (the next one must differ). */
  last: string | null;
  /** Epoch ms the move was accepted; null when the card is re-read after a failed move. */
  acceptedAt: number | null;
  busy: boolean;
}

export interface Board {
  tenant: string;
  id: string;
  awaiting: string;
}

const NEXT_CARD = `
  SELECT DISTINCT ON (process_instance_id) process_instance_id AS instance, id, version,
         task_key AS step, created_at
    FROM task.task
   WHERE tenant_id = $1 AND board_id = $2 AND column_id = $3 AND process_instance_id = ANY($4)
   ORDER BY process_instance_id, created_at DESC`;

interface Row {
  instance: string;
  id: string;
  version: string;
  step: string;
  created_at: Date;
}

export function cardCycle(pool: pg.Pool, board: Board, instances: string[]) {
  const drafts = instances.map((instance): Draft => ({
    instance,
    card: null,
    last: null,
    acceptedAt: null,
    busy: false,
  }));
  const kpi: number[] = [];

  /** Picks up the next card of every draft that waits for one. */
  async function poll() {
    const waiting = drafts.filter((draft) => !draft.card && !draft.busy);
    if (waiting.length === 0) return;
    const values = [board.tenant, board.id, board.awaiting, waiting.map((draft) => draft.instance)];
    const { rows } = await pool.query<Row>(NEXT_CARD, values);
    const byInstance = new Map(rows.map((row) => [row.instance, row]));
    for (const draft of waiting) {
      const row = byInstance.get(draft.instance);
      if (!row || row.id === draft.last || (row.step !== 'review' && row.step !== 'revise'))
        continue;
      if (draft.acceptedAt !== null) kpi.push(row.created_at.getTime() - draft.acceptedAt);
      draft.card = { id: row.id, version: Number(row.version), step: row.step };
      draft.acceptedAt = null;
    }
  }

  /** A draft whose card can be moved now, reserved until `release`; null when none is ready. */
  function take() {
    const draft = drafts.find((item) => item.card && !item.busy);
    if (!draft) return null;
    draft.busy = true;
    return draft;
  }

  /** After the move: accepted → wait for the next card; refused → read the current card again. */
  function release(draft: Draft, accepted: boolean) {
    draft.last = accepted ? (draft.card?.id ?? null) : null;
    draft.acceptedAt = accepted ? Date.now() : null;
    draft.card = null;
    draft.busy = false;
  }

  const ready = () => drafts.filter((draft) => draft.card).length;
  return { poll, take, release, ready, kpi };
}
export type CardCycle = ReturnType<typeof cardCycle>;
export type CycleDraft = NonNullable<ReturnType<CardCycle['take']>>;
