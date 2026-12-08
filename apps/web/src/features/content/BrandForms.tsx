'use client';
// Creating a brand for a business unit that has none, and renaming the selected brand (T-312b).
// The API decides scope, the one-brand-per-unit rule and the version check.
import { Button, Input } from '@lavin/ui';
import { useState } from 'react';
import { SelectField } from '../shell/SelectField.tsx';
import { BRAND_NAME_MAX, type Brand, type BrandUnit } from './brand-model.ts';
import { useT } from '../shell/LocaleProvider.tsx';

const FORM = 'flex flex-col gap-3 rounded-control border border-line bg-surface p-4';

export function CreateBrandForm(props: {
  units: BrandUnit[];
  busy: boolean;
  onCreate: (unitId: string, name: string) => void;
}) {
  const t = useT();
  const [unitId, setUnitId] = useState(props.units[0]?.id ?? '');
  const [name, setName] = useState('');
  const ready = Boolean(unitId) && name.trim().length > 0;
  return (
    <form
      aria-label={t('brand.create.title')}
      className={FORM}
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) props.onCreate(unitId, name.trim());
      }}
    >
      <h2 className="font-semibold">{t('brand.create.title')}</h2>
      <SelectField
        label={t('brand.create.unit')}
        value={unitId}
        options={props.units.map((unit) => ({ value: unit.id, label: unit.name }))}
        onChange={setUnitId}
      />
      <Input
        label={t('brand.name')}
        maxLength={BRAND_NAME_MAX}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <div>
        <Button type="submit" disabled={props.busy || !ready}>
          {t('brand.create.submit')}
        </Button>
      </div>
    </form>
  );
}

export function RenameBrandForm(props: {
  brand: Brand;
  busy: boolean;
  onRename: (name: string) => void;
}) {
  const t = useT();
  const [name, setName] = useState(props.brand.name);
  const ready = name.trim().length > 0 && name.trim() !== props.brand.name;
  return (
    <form
      aria-label={t('brand.rename.title')}
      className="flex flex-wrap items-end gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) props.onRename(name.trim());
      }}
    >
      <Input
        label={t('brand.name')}
        maxLength={BRAND_NAME_MAX}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <Button type="submit" variant="secondary" disabled={props.busy || !ready}>
        {t('brand.rename.submit')}
      </Button>
    </form>
  );
}
