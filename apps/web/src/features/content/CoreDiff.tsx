'use client';
// Compares two Brand Core versions field by field: changed text shows before and after, a changed
// list shows the items added and removed. Only fields that differ are listed.
import type { Translate } from '@lavin/i18n';
import { useId, useState } from 'react';
import { SelectField } from '../shell/SelectField.tsx';
import { diffSections, type CoreVersion, type FieldDiff } from './brand-model.ts';
import { fieldLabel } from './CoreEditor.tsx';
import { useT } from '../shell/LocaleProvider.tsx';

const versionLabel = (version: CoreVersion, t: Translate) =>
  `${t('brand.core.version', { version: version.number })} — ${t(`brand.status.${version.status}`)}`;

function Items(props: { items: string[]; label: string; className: string }) {
  if (props.items.length === 0) return null;
  return (
    <div>
      <p className="text-xs font-medium">{props.label}</p>
      <ul className={`list-inside list-disc ${props.className}`}>
        {props.items.map((item) => (
          <li key={item} dir="auto">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Change({ diff }: { diff: FieldDiff }) {
  const t = useT();
  return (
    <li data-testid="core-diff-field" className="flex flex-col gap-1 border-b border-line pb-2">
      <h3 className="text-sm font-semibold">{fieldLabel(diff.field, t)}</h3>
      {diff.kind === 'text' ? (
        <div className="grid gap-2 md:grid-cols-2">
          <p dir="auto" className="whitespace-pre-wrap rounded-control bg-subtle p-2 text-sm">
            <span className="block text-xs font-medium">{t('brand.diff.before')}</span>
            {diff.before || t('brand.diff.empty')}
          </p>
          <p dir="auto" className="whitespace-pre-wrap rounded-control bg-subtle p-2 text-sm">
            <span className="block text-xs font-medium">{t('brand.diff.after')}</span>
            {diff.after || t('brand.diff.empty')}
          </p>
        </div>
      ) : (
        <>
          <Items items={diff.added} label={t('brand.diff.added')} className="text-success-600" />
          <Items items={diff.removed} label={t('brand.diff.removed')} className="text-danger-700" />
          {diff.added.length + diff.removed.length === 0 ? (
            <p className="text-sm">{t('brand.diff.reordered')}</p>
          ) : null}
        </>
      )}
    </li>
  );
}

function Pickers(props: {
  versions: CoreVersion[];
  pair: { before: string; after: string };
  onChange: (pair: { before: string; after: string }) => void;
}) {
  const t = useT();
  const options = props.versions.map((version) => ({
    value: version.id,
    label: versionLabel(version, t),
  }));
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <SelectField
        label={t('brand.diff.from')}
        value={props.pair.before}
        options={options}
        onChange={(before) => props.onChange({ ...props.pair, before })}
      />
      <SelectField
        label={t('brand.diff.to')}
        value={props.pair.after}
        options={options}
        onChange={(after) => props.onChange({ ...props.pair, after })}
      />
    </div>
  );
}

export function CoreDiff({ versions }: { versions: CoreVersion[] }) {
  const t = useT();
  const titleId = useId();
  const [pair, setPair] = useState({
    before: versions[1]?.id ?? '',
    after: versions[0]?.id ?? '',
  });
  const find = (id: string) => versions.find((version) => version.id === id);
  const [before, after] = [find(pair.before), find(pair.after)];
  const diffs = before && after ? diffSections(before.sections, after.sections) : [];
  return (
    <section aria-labelledby={titleId} data-testid="core-diff" className="flex flex-col gap-3">
      <h2 id={titleId} className="font-semibold">
        {t('brand.diff.title')}
      </h2>
      <Pickers versions={versions} pair={pair} onChange={setPair} />
      {diffs.length === 0 ? (
        <p className="text-sm text-muted">{t('brand.diff.none')}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {diffs.map((diff) => (
            <Change key={diff.field} diff={diff} />
          ))}
        </ul>
      )}
    </section>
  );
}
