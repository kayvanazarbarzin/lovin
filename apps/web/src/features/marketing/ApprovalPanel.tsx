'use client';
// Approval of a campaign (T-326, BPM-CAMPAIGN-01): each open card of the campaign with the outcomes
// its stage offers, moved through `POST /tasks/{id}/transition` like a kanban drop (the campaign
// rules run there: approver ≠ author, reason for rework/reject/cancel), and the step history.
import type { MessageKey } from '@lavin/i18n';
import { formatDate } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useState } from 'react';
import { moveCard } from '../../app/(app)/tasks/boards/actions.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { TextAreaField } from '../shell/TextAreaField.tsx';
import { needsReason, type CampaignStep, type DecisionCard } from './campaign-model.ts';
import { useAction } from './FormShell.tsx';

export interface ApprovalPanelProps {
  decisions: DecisionCard[];
  steps: CampaignStep[];
  userId: string;
  onDone: () => void;
}

const OUTCOMES = new Set([
  'submitted',
  'reviewed',
  'approved',
  'changes_requested',
  'rejected',
  'resubmitted',
  'withdrawn',
  'started',
  'completed',
  'cancelled',
]);
const outcomeKey = (outcome: string) =>
  (OUTCOMES.has(outcome)
    ? `marketing.outcome.${outcome}`
    : 'marketing.outcome.other') as MessageKey;

type Choice = DecisionCard['choices'][number];

/** The move as a card drop; its refusal keeps the API's code and the rules' detail. */
async function decideCard(card: DecisionCard, choice: Choice, reason: string) {
  const move = { taskId: card.id, columnId: choice.columnId, version: card.version };
  const outcome = await moveCard({ ...move, ...(reason ? { formData: { reason } } : {}) });
  return outcome.ok ? { ok: true as const, value: outcome.task } : outcome;
}

function Choices(props: { card: DecisionCard; busy: boolean; onChoose: (choice: Choice) => void }) {
  const t = useT();
  return (
    <div className="flex flex-wrap gap-2">
      {props.card.choices.map((choice) => (
        <Button
          key={choice.outcome}
          type="button"
          variant={needsReason(choice.outcome) ? 'secondary' : 'primary'}
          disabled={props.busy}
          onClick={() => props.onChoose(choice)}
        >
          {t(outcomeKey(choice.outcome))}
        </Button>
      ))}
    </div>
  );
}

function Decision({ card, onDone }: { card: DecisionCard; onDone: () => void }) {
  const t = useT();
  const [reason, setReason] = useState('');
  const action = useAction();
  const decide = (choice: Choice) => {
    const text = reason.trim();
    if (needsReason(choice.outcome) && !text)
      return action.setNotice(t('marketing.problem.reason'));
    void action.run(() => decideCard(card, choice, text), onDone);
  };
  return (
    <li
      data-testid="decision-card"
      className="flex flex-col gap-2 rounded-control border border-line p-3"
    >
      <p className="font-semibold" dir="auto">
        {card.title}
      </p>
      <TextAreaField
        label={t('marketing.approval.reason')}
        maxLength={2000}
        rows={2}
        value={reason}
        onChange={setReason}
      />
      <Choices card={card} busy={action.busy} onChoose={decide} />
      <p role="status" aria-live="polite">
        {action.notice}
      </p>
    </li>
  );
}

function History({ steps, userId }: { steps: CampaignStep[]; userId: string }) {
  const t = useT();
  const locale = useLocale();
  if (steps.length === 0) return <p>{t('marketing.history.empty')}</p>;
  const actor = (id: string | null) =>
    id === null
      ? t('marketing.history.system')
      : id === userId
        ? t('marketing.history.you')
        : t('marketing.history.other');
  return (
    <ol className="flex flex-col gap-1" aria-label={t('marketing.history.title')}>
      {steps.map((step) => (
        <li key={`${step.step}-${step.created_at}`} data-testid="campaign-step" className="text-sm">
          {formatDate(new Date(step.created_at), { locale, withTime: true })} ·{' '}
          {t(outcomeKey(step.outcome))} · {actor(step.actor_id)}
          {step.reason ? (
            <span dir="auto">
              {' '}
              · {t('marketing.history.reason')}: {step.reason}
            </span>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

export function ApprovalPanel(props: ApprovalPanelProps) {
  const t = useT();
  return (
    <section className="flex flex-col gap-3" aria-labelledby="approval-heading">
      <h2 id="approval-heading" className="text-lg font-semibold">
        {t('marketing.approval.title')}
      </h2>
      {props.decisions.length > 0 ? (
        <ul className="flex flex-col gap-2" aria-label={t('marketing.approval.open')}>
          {props.decisions.map((card) => (
            <Decision key={card.id} card={card} onDone={props.onDone} />
          ))}
        </ul>
      ) : (
        <p>{t('marketing.approval.none')}</p>
      )}
      <h3 className="font-semibold">{t('marketing.history.title')}</h3>
      <History steps={props.steps} userId={props.userId} />
    </section>
  );
}
