'use client';
// Forms of the ads page (T-505) for holders of `marketing.campaign.edit`: a new ad account (unit,
// platform, platform id, name, currency, optional UTM source = the channel its spend is reported
// under) and a new ad set credited to one campaign.
import { Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Outcome } from '../../lib/api-call.ts';
import { createAdAccount, createAdSet } from '../../app/(app)/marketing/ads/actions.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import { AD_PLATFORMS, type AdAccount, type AdAccountForm, type AdSetForm } from './ads-model.ts';
import { FormShell, useAction } from './FormShell.tsx';

type Option = { id: string; name: string };
const optionsOf = (items: Option[]) => items.map((item) => ({ value: item.id, label: item.name }));

/** Form state plus a save that clears the form and reloads the page's data on success. */
function useSavedForm<Form>(initial: Form, call: (form: Form) => Promise<Outcome<unknown>>) {
  const router = useRouter();
  const action = useAction();
  const [form, setForm] = useState(initial);
  const set = (key: keyof Form, value: string) =>
    setForm((current) => ({ ...current, [key]: value }));
  const save = () =>
    void action.run(
      () => call(form),
      () => {
        setForm(initial);
        router.refresh();
      },
    );
  return { form, set, shell: { busy: action.busy, notice: action.notice, onSubmit: save } };
}

interface TextProps {
  label: string;
  value: string;
  max: number;
  dir: 'ltr' | 'auto';
  onChange: (value: string) => void;
}

const Text = (props: TextProps) => (
  <Input
    label={props.label}
    maxLength={props.max}
    dir={props.dir}
    value={props.value}
    onChange={(event) => props.onChange(event.target.value)}
  />
);

const ACCOUNT_TEXTS = [
  ['external_id', 100, 'ltr'],
  ['name', 200, 'auto'],
  ['currency', 3, 'ltr'],
  ['utm_source', 100, 'ltr'],
] as const;

const blankAccount = (units: Option[]): AdAccountForm => ({
  business_unit_id: units[0]?.id ?? '',
  platform: 'yektanet',
  external_id: '',
  name: '',
  currency: 'IRR',
  utm_source: '',
});

const blankSet = (props: { accounts: Option[]; campaigns: Option[] }): AdSetForm => ({
  ad_account_id: props.accounts[0]?.id ?? '',
  campaign_id: props.campaigns[0]?.id ?? '',
  external_id: '',
  name: '',
});

export function NewAdAccount({ units }: { units: Option[] }) {
  const t = useT();
  const { form, set, shell } = useSavedForm(blankAccount(units), createAdAccount);
  const platforms = AD_PLATFORMS.map((value) => ({ value, label: t(`ads.platform.${value}`) }));
  return (
    <FormShell label={t('ads.account.new')} submit={t('ads.account.create')} {...shell}>
      <SelectField
        label={t('ads.account.unit')}
        value={form.business_unit_id}
        options={optionsOf(units)}
        onChange={(value) => set('business_unit_id', value)}
      />
      <SelectField
        label={t('ads.account.platform')}
        value={form.platform}
        options={platforms}
        onChange={(value) => set('platform', value)}
      />
      {ACCOUNT_TEXTS.map(([key, max, dir]) => (
        <Text
          key={key}
          label={t(`ads.account.${key}`)}
          {...{ max, dir }}
          value={form[key]}
          onChange={(value) => set(key, value)}
        />
      ))}
    </FormShell>
  );
}

export function NewAdSet(props: { accounts: AdAccount[]; campaigns: Option[] }) {
  const t = useT();
  const { form, set, shell } = useSavedForm(blankSet(props), createAdSet);
  return (
    <FormShell label={t('ads.set.new')} submit={t('ads.set.create')} {...shell}>
      <SelectField
        label={t('ads.set.account')}
        value={form.ad_account_id}
        options={optionsOf(props.accounts)}
        onChange={(value) => set('ad_account_id', value)}
      />
      <SelectField
        label={t('ads.set.campaign')}
        value={form.campaign_id}
        options={optionsOf(props.campaigns)}
        onChange={(value) => set('campaign_id', value)}
      />
      {(['external_id', 'name'] as const).map((key) => (
        <Text
          key={key}
          label={t(`ads.set.${key}`)}
          max={key === 'name' ? 200 : 100}
          dir={key === 'name' ? 'auto' : 'ltr'}
          value={form[key]}
          onChange={(value) => set(key, value)}
        />
      ))}
    </FormShell>
  );
}
