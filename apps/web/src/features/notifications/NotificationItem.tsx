'use client';
// One notification: subject, text and time; an unread one is marked and can be marked read; one
// about a page opens it (and is marked read on the way).
import { formatDate } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import type { ComponentProps } from 'react';
import { markNotificationRead, openNotification } from '../../app/(app)/notifications/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import type { Lost } from '../../lib/settled.ts';
import { useFormAction } from '../../lib/use-form-action.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { targetOf, type Notification } from './model.ts';

/** A button that is a form of its own, so it works before React is ready; a lost answer is said. */
function ActionButton(props: {
  action: () => Promise<undefined>;
  label: string;
  variant?: ComponentProps<typeof Button>['variant'];
}) {
  const t = useT();
  const { state, pending, form } = useFormAction<Lost | undefined>(
    props.action,
    undefined,
    (lost) => lost,
  );
  return (
    <form {...form} className="flex flex-wrap items-center gap-2">
      <Button
        type="submit"
        size="sm"
        disabled={pending}
        {...(props.variant ? { variant: props.variant } : {})}
      >
        {props.label}
      </Button>
      {state ? (
        <p role="alert" className="text-sm text-danger-600">
          {t(problemKey({}, state))}
        </p>
      ) : null}
    </form>
  );
}

function ItemActions({ item }: { item: Notification }) {
  const t = useT();
  const open = { id: item.id, template: item.template, params: item.params };
  return (
    <div className="flex flex-wrap gap-2">
      {targetOf(item) ? (
        <ActionButton action={openNotification.bind(null, open)} label={t('notifications.open')} />
      ) : null}
      {item.read_at === null ? (
        <ActionButton
          action={markNotificationRead.bind(null, item.id)}
          label={t('notifications.markRead')}
          variant="secondary"
        />
      ) : null}
    </div>
  );
}

export function NotificationItem({ item }: { item: Notification }) {
  const t = useT();
  const locale = useLocale();
  const unread = item.read_at === null;
  const frame = unread ? 'border-brand-600 bg-surface' : 'border-line';
  return (
    <li className={`flex flex-col gap-2 rounded-control border p-4 ${frame}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2>
          {unread ? (
            <span className="me-2 text-sm text-brand-700">{t('notifications.unread')}</span>
          ) : null}
          <bdi>{item.subject}</bdi>
        </h2>
        <time dateTime={item.created_at} className="text-sm text-muted">
          {formatDate(new Date(item.created_at), { locale, withTime: true })}
        </time>
      </div>
      <p>
        <bdi>{item.text}</bdi>
      </p>
      <ItemActions item={item} />
    </li>
  );
}
