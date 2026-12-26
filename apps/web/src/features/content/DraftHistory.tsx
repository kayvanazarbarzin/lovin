'use client';
// Version history of a draft (T-315): every version with its author and time (a rollback names
// the version it restored), "back to version n" for editors, and the diff of any two versions —
// changed blocks show removed words struck through and added words underlined.
import { formatDate } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useState } from 'react';
import { compareVersions } from '../../app/(app)/content/drafts/actions.ts';
import { settled } from '../../lib/settled.ts';
import { SelectField } from '../shell/SelectField.tsx';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import type { BlockDiff, DraftDiff, VersionMeta } from './draft-model.ts';
import { draftProblemText } from './draft-problems.ts';

export interface DraftHistoryProps {
  draftId: string;
  versions: VersionMeta[];
  current: number;
  names: ReadonlyMap<string, string>;
  canEdit: boolean;
  busy: boolean;
  onRollback: (number: number) => void;
}

function DiffBlock({ item }: { item: BlockDiff }) {
  if (item.op === 'changed')
    return (
      <p dir={item.after.dir} className="whitespace-pre-wrap">
        {item.words.map((part, index) =>
          part.op === 'same' ? (
            <span key={index}>{part.text}</span>
          ) : part.op === 'added' ? (
            <ins key={index} className="text-success-600">
              {part.text}
            </ins>
          ) : (
            <del key={index} className="text-danger-700">
              {part.text}
            </del>
          ),
        )}
      </p>
    );
  const style = { same: 'text-muted', added: 'text-success-600', removed: 'text-danger-700' };
  const Tag = item.op === 'added' ? 'ins' : item.op === 'removed' ? 'del' : 'p';
  return (
    <Tag dir={item.block.dir} className={`block whitespace-pre-wrap ${style[item.op]}`}>
      {item.block.text}
    </Tag>
  );
}

function useCompare(draftId: string, current: number) {
  const t = useT();
  const [range, setRange] = useState({ from: Math.max(1, current - 1), to: current });
  const [diff, setDiff] = useState<DraftDiff | null>(null);
  const [notice, setNotice] = useState('');
  const run = async () => {
    const outcome = await settled(compareVersions(draftId, range.from, range.to));
    if (!outcome.ok) return setNotice(draftProblemText(outcome, t));
    setNotice('');
    setDiff(outcome.value);
  };
  return { range, setRange, diff, notice, run };
}

function DiffResult({ diff }: { diff: DraftDiff }) {
  return (
    <div
      data-testid="draft-diff"
      className="flex flex-col gap-1 rounded-control border border-line bg-surface p-3"
    >
      {diff.blocks.map((item, index) => (
        <DiffBlock key={index} item={item} />
      ))}
    </div>
  );
}

function Compare({ draftId, versions, current }: DraftHistoryProps) {
  const t = useT();
  const { range, setRange, diff, notice, run } = useCompare(draftId, current);
  const options = versions.map((version) => ({
    value: String(version.number),
    label: t('draft.versionNumber', { version: version.number }),
  }));
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-2">
        <SelectField
          label={t('draft.diff.from')}
          value={String(range.from)}
          options={options}
          onChange={(v) => setRange({ ...range, from: Number(v) })}
        />
        <SelectField
          label={t('draft.diff.to')}
          value={String(range.to)}
          options={options}
          onChange={(v) => setRange({ ...range, to: Number(v) })}
        />
        <Button type="button" variant="secondary" onClick={() => void run()}>
          {t('draft.diff.compare')}
        </Button>
      </div>
      <p role="status">{notice}</p>
      {diff ? <DiffResult diff={diff} /> : null}
    </div>
  );
}

export function DraftHistory(props: DraftHistoryProps) {
  const t = useT();
  const locale = useLocale();
  return (
    <section aria-label={t('draft.history')} className="flex flex-col gap-3">
      <h2>{t('draft.history')}</h2>
      <ul className="flex flex-col gap-2">
        {props.versions.map((version) => (
          <li key={version.number} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium">
              {t('draft.versionNumber', { version: version.number })}
            </span>
            <span className="text-muted">
              {props.names.get(version.created_by) ?? version.created_by} ·{' '}
              {formatDate(new Date(version.created_at), { locale, withTime: true })}
              {version.restored_from
                ? ` · ${t('draft.restoredFrom', { version: version.restored_from })}`
                : ''}
            </span>
            {props.canEdit && version.number !== props.current ? (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={props.busy}
                onClick={() => props.onRollback(version.number)}
              >
                {t('draft.rollback', { version: version.number })}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {/* A new current version resets the compared pair to (previous, current). */}
      {props.versions.length > 1 ? <Compare key={props.current} {...props} /> : null}
    </section>
  );
}
