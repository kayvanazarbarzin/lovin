'use client';
// Deal moves on the board (T-541): show the move, ask POST /deals/{id}/transitions, then take the
// server's board either way. A refusal returns the card and says the guard's reason. A move to a
// "lost" stage asks for the reason first; a stage that needs a note asks for it when refused so.
// The board is read from the CRM projection, which follows a write within a second or so (ADR-006),
// so after a move the board is read again until it shows the deal's new version.
import { useState, type Dispatch, type SetStateAction } from 'react';
import {
  moveDeal,
  reloadBoard,
  type MoveInput,
  type MoveResult,
} from '../../app/(app)/crm/deals/actions.ts';
import { answerOr } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { findCard, moveCard, moveNeeds, refusalKey, type DealBoard } from './deal-model.ts';

export type BoardMessage = { tone: 'error' | 'success'; text: string } | null;

export interface PendingMove {
  dealId: string;
  stageId: string;
  need: 'lost_reason' | 'note';
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The server's board once it shows the deal at `version`; `null` if it has not after a few tries. */
async function boardWith(pipelineKey: string, dealId: string, version: number) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const fresh = await answerOr(reloadBoard(pipelineKey), () => null);
    if (fresh && (findCard(fresh, dealId)?.version ?? 0) >= version) return fresh;
    await pause(400);
  }
  return null;
}

/** After a refusal the server's board (the card returns); after a move, once it shows the move. */
async function boardAfter(outcome: MoveResult, board: DealBoard, dealId: string) {
  if (!outcome.ok) return (await answerOr(reloadBoard(board.id), () => null)) ?? board;
  return boardWith(board.id, dealId, outcome.deal.version);
}

const send = (move: MoveInput) =>
  answerOr(moveDeal(move), (lost): MoveResult => ({ ok: false, status: 0, detail: lost.code }));

export function useDealMoves(board: DealBoard, setBoard: Dispatch<SetStateAction<DealBoard>>) {
  const t = useT();
  const [pending, setPending] = useState<PendingMove | null>(null);
  const [message, setMessage] = useState<BoardMessage>(null);
  const [busy, setBusy] = useState(false);

  const commit = async (move: { dealId: string; stageId: string }, extra = {}) => {
    const card = findCard(board, move.dealId);
    const column = board.columns.find((item) => item.id === move.stageId);
    if (!card || !column) return;
    setBusy(true);
    setBoard((current) => moveCard(current, move.dealId, move.stageId));
    const outcome = await send({ ...move, version: card.version, ...extra });
    const fresh = await boardAfter(outcome, board, move.dealId);
    if (fresh) setBoard(fresh);
    setBusy(false);
    setPending(null);
    const names = { title: card.title, column: column.name };
    if (outcome.ok) return setMessage({ tone: 'success', text: t('tasks.board.moved', names) });
    if (outcome.detail === 'note_required') return setPending({ ...move, need: 'note' });
    setMessage({ tone: 'error', text: t(refusalKey(outcome)) });
  };

  /** A drop or a menu choice: ask for a lost reason first when the target closes the deal as lost. */
  const drop = (dealId: string, stageId: string) => {
    const card = findCard(board, dealId);
    if (!card || card.stage_id === stageId || busy) return;
    const need = moveNeeds(
      board.columns.find((item) => item.id === stageId),
      card,
    );
    if (need) setPending({ dealId, stageId, need });
    else void commit({ dealId, stageId });
  };

  const finish = (text: string) => {
    if (!pending) return;
    const extra = pending.need === 'lost_reason' ? { lostReason: text } : { note: text };
    void commit({ dealId: pending.dealId, stageId: pending.stageId }, extra);
  };

  return { pending, cancel: () => setPending(null), finish, drop, message, busy };
}
