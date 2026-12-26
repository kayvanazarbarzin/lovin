'use client';
// Dropping an item on a day: the owner's API moves it (touchpoint PATCH or the content schedule
// move, a BPM transition); the page then reloads. The message says what happened — moved, sent back
// to approval (freeze window), or why the API refused.
import type { MessageKey, Translate } from '@lavin/i18n';
import type { CalendarDay } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { moveCalendarItem } from '../../app/(app)/calendar/actions.ts';
import { problemKey, type Problem } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { dayLabel, movedTime, type CalendarItem } from './calendar-model.ts';

export type Message = { tone: 'ok' | 'error'; text: string } | null;

const PROBLEMS: Record<string, MessageKey> = {
  VERSION_CONFLICT: 'calendar.problem.versionConflict',
  NOT_SCHEDULABLE: 'calendar.problem.notSchedulable',
  CARD_NOT_READY: 'calendar.problem.cardNotReady',
  NO_COLUMN_FOR_OUTCOME: 'calendar.problem.noColumn',
  FORM_INVALID: 'calendar.problem.pastTime',
  TRANSITION_REJECTED: 'calendar.problem.rejected',
  WORKFLOW_UNAVAILABLE: 'calendar.problem.unavailable',
};

export const calendarProblem = (problem: Problem, t: Translate) => t(problemKey(PROBLEMS, problem));

export function useCalendarMove() {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const move = async (item: CalendarItem, day: CalendarDay) => {
    setBusy(true);
    const outcome = await settled(
      moveCalendarItem(item, movedTime(item.starts_at, day).toISOString()),
    );
    setBusy(false);
    if (!outcome.ok) {
      setMessage({ tone: 'error', text: calendarProblem(outcome, t) });
      return;
    }
    const params = { title: item.title, date: dayLabel(day, locale) };
    const toApproval = outcome.value.status === 'in_approval';
    const key = toApproval ? 'calendar.movedToApproval' : 'calendar.moved';
    setMessage({ tone: 'ok', text: t(key, params) });
    router.refresh();
  };
  return { busy, message, move };
}
