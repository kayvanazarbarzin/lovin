'use client';
// One stage of the deal board and its cards (T-541). A card is dragged by its title area (pointer,
// or keyboard through dnd-kit); next to it, a link to the deal and a "move to" menu of the stages
// the deal's own pipeline version allows, so a move works with the keyboard alone. A card names its
// owner (T-592).
import { useDraggable, useDroppable } from '@dnd-kit/core';
import { formatNumber } from '@lavin/i18n';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import type { DealCard, DealColumn } from './deal-model.ts';

interface CardProps {
  card: DealCard;
  stages: { id: string; name: string }[];
  disabled: boolean;
  onMove: (dealId: string, stageId: string) => void;
}

function MoveMenu({ card, stages, disabled, onMove }: CardProps) {
  const t = useT();
  const targets = card.allowed_targets.map(
    (id) => stages.find((stage) => stage.id === id) ?? { id, name: id },
  );
  if (targets.length === 0) return null;
  return (
    <details className="text-xs">
      <summary className="cursor-pointer text-brand-700 underline">
        {t('crm.deal.moveTo', { title: card.title })}
      </summary>
      <ul className="mt-1 flex flex-col gap-1">
        {targets.map((stage) => (
          <li key={stage.id}>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onMove(card.id, stage.id)}
              className="text-start text-brand-700 underline hover:decoration-2 disabled:opacity-50"
            >
              <bdi>{stage.name}</bdi>
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** What the card shows: title, amount when visible, owner's name (T-592). */
function CardFacts({ card }: { card: DealCard }) {
  const t = useT();
  const locale = useLocale();
  return (
    <>
      <p className="text-sm font-medium text-ink">
        <bdi>{card.title}</bdi>
      </p>
      {card.amount === null ? null : (
        <p className="text-xs text-muted">
          {t('crm.deal.amountShort', { amount: formatNumber(card.amount, locale) })}
        </p>
      )}
      {card.owner_name ? (
        <p className="text-xs text-muted">
          <bdi>{t('crm.deal.ownerShort', { name: card.owner_name })}</bdi>
        </p>
      ) : null}
    </>
  );
}

function Card(props: CardProps) {
  const t = useT();
  const { card, disabled } = props;
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: card.id,
    disabled,
  });
  const style = transform
    ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` }
    : undefined;
  return (
    <li data-testid="deal-card" data-deal-id={card.id} className="flex flex-col gap-1">
      <div
        ref={setNodeRef}
        style={style}
        className={`rounded-control border border-line bg-surface p-3 shadow-sm focus-visible:outline-2 focus-visible:outline-brand-600 ${
          isDragging ? 'relative z-10 opacity-80 shadow-lg' : ''
        }`}
        {...attributes}
        {...listeners}
      >
        <CardFacts card={card} />
      </div>
      <a href={`/crm/deals/${card.id}`} className="text-xs text-brand-700 underline">
        {t('crm.deal.open', { title: card.title })}
      </a>
      <MoveMenu {...props} />
    </li>
  );
}

function ColumnHeader({ column, count }: { column: DealColumn; count: number }) {
  const t = useT();
  return (
    <header className="flex items-baseline justify-between gap-2 rounded-control bg-subtle px-3 py-2">
      <h2 id={`stage-${column.id}`} className="text-sm font-semibold text-ink">
        <bdi>{column.name}</bdi>
      </h2>
      <span className="text-xs text-muted">{t('tasks.board.cards', { count })}</span>
    </header>
  );
}

export function DealColumnView(props: {
  column: DealColumn;
  cards: DealCard[];
  stages: { id: string; name: string }[];
  disabled: boolean;
  onMove: (dealId: string, stageId: string) => void;
}) {
  const { column } = props;
  const { setNodeRef, isOver } = useDroppable({ id: column.id });
  return (
    <section aria-labelledby={`stage-${column.id}`} className="flex min-w-56 flex-col gap-2">
      <ColumnHeader column={column} count={props.cards.length} />
      <ul
        ref={setNodeRef}
        aria-label={column.name}
        data-testid="deal-column"
        data-stage-id={column.id}
        className={`flex min-h-24 flex-col gap-3 rounded-control border border-dashed p-2 ${
          isOver ? 'border-brand-600 bg-subtle' : 'border-transparent'
        }`}
      >
        {props.cards.map((card) => (
          <Card
            key={card.id}
            card={card}
            stages={props.stages}
            disabled={props.disabled}
            onMove={props.onMove}
          />
        ))}
      </ul>
    </section>
  );
}
