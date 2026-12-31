'use client';
// Swimlane grouping, card filters and personal saved views (stored by the API per user).
import { Button, ConfirmButton, Input, Select } from '@lavin/ui';
import { useState } from 'react';
import { SWIMLANES, type SavedView, type Swimlane, type ViewFilters } from './board-model.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';

export interface ToolbarProps {
  swimlane: Swimlane;
  filters: ViewFilters;
  views: SavedView[];
  viewId: string;
  onSwimlane: (value: Swimlane) => void;
  onFilters: (value: ViewFilters) => void;
  onView: (id: string) => void;
  onSaveView: (name: string) => Promise<boolean>;
  onDeleteView: () => void;
}

const DEFAULT_VIEW = 'default';

function DeleteView({ onDelete }: { onDelete: () => void }) {
  const t = useT();
  return (
    <ConfirmButton
      locale={useLocale()}
      question={t('tasks.board.view.delete.question')}
      consequence={t('tasks.board.view.delete.consequence')}
      action={t('tasks.board.view.delete')}
      onConfirm={onDelete}
    />
  );
}

function ViewControls(props: ToolbarProps) {
  const t = useT();
  const locale = useLocale();
  const [name, setName] = useState('');
  const options = [
    { value: DEFAULT_VIEW, label: t('tasks.board.view.default') },
    ...props.views.map((view) => ({ value: view.id, label: view.name })),
  ];
  const save = async () => {
    if (name.trim() && (await props.onSaveView(name.trim()))) setName('');
  };
  return (
    <div className="flex max-w-full flex-wrap items-end gap-2">
      <Select
        locale={locale}
        label={t('tasks.board.view')}
        options={options}
        value={props.viewId || DEFAULT_VIEW}
        onValueChange={(id) => props.onView(id === DEFAULT_VIEW ? '' : id)}
      />
      {props.viewId ? <DeleteView onDelete={props.onDeleteView} /> : null}
      <Input
        label={t('tasks.board.view.name')}
        value={name}
        maxLength={60}
        onChange={(event) => setName(event.target.value)}
      />
      <Button variant="secondary" onClick={() => void save()} disabled={!name.trim()}>
        {t('tasks.board.view.save')}
      </Button>
    </div>
  );
}

export function BoardToolbar(props: ToolbarProps) {
  const t = useT();
  const locale = useLocale();
  const { swimlane, filters, onSwimlane, onFilters } = props;
  return (
    <div className="flex flex-wrap items-end gap-3 rounded-control border border-line bg-surface p-3">
      <Select
        locale={locale}
        label={t('tasks.board.swimlane')}
        options={SWIMLANES.map((value) => ({ value, label: t(`tasks.swimlane.${value}`) }))}
        value={swimlane}
        onValueChange={(value) => onSwimlane(value as Swimlane)}
      />
      <Input
        label={t('tasks.board.filter')}
        type="search"
        value={filters.query ?? ''}
        maxLength={100}
        onChange={(event) => onFilters({ ...filters, query: event.target.value })}
      />
      <label className="flex h-10 items-center gap-2 text-sm text-ink">
        <input
          type="checkbox"
          checked={filters.mine === true}
          onChange={(event) => onFilters({ ...filters, mine: event.target.checked })}
        />
        {t('tasks.board.mine')}
      </label>
      <ViewControls {...props} />
    </div>
  );
}
