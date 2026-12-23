'use client';
// One tool action the agent proposed: what it would do, its state, and — while pending — the
// human's confirm / reject. Nothing runs before confirm.
import type { Translate } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { actionSummary, type ActionView } from './assist-model.ts';
import { useT } from '../shell/LocaleProvider.tsx';

export interface ActionItemProps {
  action: ActionView;
  busy: boolean;
  onDecide: (action: ActionView, decision: 'confirm' | 'reject') => void;
}

const TOOLS = ['create_lead', 'create_case', 'create_task', 'book_meeting', 'handoff'] as const;
const toolLabel = (tool: string, t: Translate) =>
  (TOOLS as readonly string[]).includes(tool)
    ? t(`ai.tool.${tool as (typeof TOOLS)[number]}`)
    : tool;

export function ActionItem({ action, busy, onDecide }: ActionItemProps) {
  const t = useT();
  return (
    <li
      data-testid="ai-action"
      data-status={action.status}
      className="flex flex-col gap-2 rounded-control border border-line bg-surface p-3 text-sm"
    >
      <p className="font-medium">{toolLabel(action.tool, t)}</p>
      <p dir="auto">{actionSummary(action)}</p>
      <p data-testid="ai-action-status" className="text-muted">
        {t(`ai.action.status.${action.status}`)}
      </p>
      {action.status === 'pending' ? (
        <div className="flex gap-2">
          <Button size="sm" disabled={busy} onClick={() => onDecide(action, 'confirm')}>
            {t('ai.action.confirm')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => onDecide(action, 'reject')}
          >
            {t('ai.action.reject')}
          </Button>
        </div>
      ) : null}
    </li>
  );
}
