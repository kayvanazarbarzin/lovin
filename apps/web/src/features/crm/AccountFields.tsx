'use client';
// The account form's classification and address fields (T-536). Customer type, tier and industry
// come from the tenant's lists; in Iran the province is picked from the 31 provinces, elsewhere it
// is free text. The API checks the lists and the postal code again (422).
import { IRAN_PROVINCES, isIranProvince } from '@lavin/i18n';
import { Input } from '@lavin/ui';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import { isIran, LIST_OF, type AccountChoices, type Choice } from './account-model.ts';
import { maxLength, type FieldName, type RecordForm } from './model.ts';

export type Change = (name: FieldName, value: string) => void;
interface Props {
  form: RecordForm;
  choices: AccountChoices;
  change: Change;
}

/** The list's choices; a stored value that is no longer in the list stays visible as itself. */
function optionsOf(items: Choice[], current: string | undefined) {
  const options = items.map((item) => ({ value: item.key, label: item.label }));
  if (current && !items.some((item) => item.key === current))
    options.push({ value: current, label: current });
  return options;
}

function ListField({ name, ...props }: Props & { name: keyof typeof LIST_OF }) {
  const t = useT();
  return (
    <SelectField
      label={t(`crm.field.${name}`)}
      value={props.form[name] ?? ''}
      options={[
        { value: '', label: t('crm.choose') },
        ...optionsOf(props.choices[LIST_OF[name]], props.form[name]),
      ]}
      onChange={(value) => props.change(name, value)}
    />
  );
}

function ProvinceField({ form, change }: Omit<Props, 'choices'>) {
  const t = useT();
  const locale = useLocale();
  if (!isIran(form.country))
    return (
      <Input
        label={t('crm.field.province')}
        value={form.province ?? ''}
        maxLength={maxLength('province')}
        onChange={(event) => change('province', event.target.value)}
      />
    );
  const provinces = IRAN_PROVINCES.map((code) => ({ value: code, label: t(`province.${code}`) }));
  provinces.sort((a, b) => a.label.localeCompare(b.label, locale));
  // A province written while the country was another one stays visible until it is replaced.
  const current = form.province ?? '';
  const stored = current && !isIranProvince(current) ? [{ value: current, label: current }] : [];
  return (
    <SelectField
      label={t('crm.field.province')}
      value={form.province ?? ''}
      options={[{ value: '', label: t('crm.choose') }, ...stored, ...provinces]}
      onChange={(value) => change('province', value)}
    />
  );
}

export function AccountFields(props: Props) {
  const t = useT();
  const { form, change } = props;
  const text = (name: FieldName) => ({
    label: t(`crm.field.${name}`),
    value: form[name] ?? '',
    maxLength: maxLength(name),
    onChange: (event: { target: { value: string } }) => change(name, event.target.value),
  });
  return (
    <>
      <ListField {...props} name="customer_type" />
      <ListField {...props} name="tier" />
      <ListField {...props} name="industry" />
      <Input
        {...text('country')}
        dir="ltr"
        hint={t('crm.countryHint')}
        onChange={(event) => {
          change('country', event.target.value.toUpperCase());
          change('province', '');
        }}
      />
      <ProvinceField form={form} change={change} />
      <Input {...text('city')} />
      <Input
        {...text('postal_code')}
        dir="ltr"
        inputMode="numeric"
        {...(isIran(form.country) ? { hint: t('crm.postalHint') } : {})}
      />
      <Input {...text('address_line')} />
    </>
  );
}
