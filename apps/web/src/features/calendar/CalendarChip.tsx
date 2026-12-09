'use client';
// One calendar item: time, title, kind (with channel or format) and stage. An item the caller may
// move is a dnd-kit draggable (pointer, or keyboard Space/Enter + arrows); content links to its
// draft beside the chip (never inside the draggable, so controls are not nested).
import { useDraggable } from '@dnd-kit/core';
import type { MessageKey } from '@lavin/i18n';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { timeLabel, type CalendarItem } from './calendar-model.ts';

export function ItemText({ item }: { item: CalendarItem }) {
  const t = useT();
  const locale = useLocale();
  const detail = item.channel
    ? t(`calendar.channel.${item.channel}` as MessageKey)
    : item.format
      ? t(`draft.formats.${item.format}` as MessageKey)
      : '';
  return (
    <>
      {item.starts_at ? (
        <time dateTime={item.starts_at} className="me-1 tabular-nums">
          {timeLabel(item.starts_at, locale)}
        </time>
      ) : null}
      <bdi className="font-medium">{item.title}</bdi>
      <span className="block text-muted">
        {t(`calendar.kind.${item.kind}`)} · {detail} ·{' '}
        <span data-testid="calendar-item-status">
          {t(`calendar.status.${item.status}` as MessageKey)}
        </span>
      </span>
    </>
  );
}

function DraftLink({ item }: { item: CalendarItem }) {
  const t = useT();
  if (!item.draft_id) return null;
  return (
    <a
      href={`/content/drafts/${item.draft_id}`}
      className="text-brand-700 underline"
      aria-label={t('calendar.openDraft', { title: item.title })}
    >
      ↗
    </a>
  );
}

export function CalendarChip({ item, busy }: { item: CalendarItem; busy: boolean }) {
  const movable = item.editable && !busy;
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: `${item.kind}:${item.id}`,
    disabled: !movable,
    data: { item },
  });
  const style = transform
    ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` }
    : undefined;
  return (
    <li
      data-testid="calendar-item"
      data-item-id={item.id}
      data-kind={item.kind}
      className="flex items-start gap-1"
    >
      <div
        ref={setNodeRef}
        style={style}
        className={[
          'min-w-0 flex-1 rounded border-s-2 bg-subtle px-1 text-xs',
          item.kind === 'content' ? 'border-brand-600' : 'border-line',
          movable ? 'cursor-grab focus-visible:outline-2 focus-visible:outline-brand-600' : '',
          isDragging ? 'relative z-10 opacity-80 shadow-lg' : '',
        ].join(' ')}
        {...(movable ? { ...attributes, ...listeners } : {})}
      >
        <ItemText item={item} />
      </div>
      <DraftLink item={item} />
    </li>
  );
}
