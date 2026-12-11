// Account list filters (T-536): customer type, tier and industry from the tenant's lists and the
// province; a customer group when the caller may see groups (T-537). Plain selects inside the
// list's GET form, so they work before the page hydrates.
import { IRAN_PROVINCES, type Locale, type Translate } from '@lavin/i18n';
import {
  ACCOUNT_FILTERS,
  type AccountChoices,
  type AccountFilter,
  type Choice,
} from './account-model.ts';

function provinces(t: Translate, locale: Locale): Choice[] {
  const items = IRAN_PROVINCES.map((code) => ({ key: code, label: t(`province.${code}`) }));
  return items.sort((a, b) => a.label.localeCompare(b.label, locale));
}

export function AccountFilterFields(props: {
  choices: AccountChoices;
  groups: Choice[];
  exact: Partial<Record<AccountFilter, string>>;
  t: Translate;
  locale: Locale;
}) {
  const { choices, t } = props;
  const lists: Record<AccountFilter, Choice[]> = {
    customer_type: choices.customer_types,
    tier: choices.tiers,
    industry: choices.industries,
    province: provinces(t, props.locale),
    group: props.groups,
  };
  const shown = ACCOUNT_FILTERS.filter((name) => name !== 'group' || props.groups.length > 0);
  // A label that wraps a select also names it by its options' text, so it points at it by id.
  return shown.map((name) => (
    <div key={name} className="flex flex-col gap-1">
      <label htmlFor={`account-filter-${name}`} className="text-sm font-medium">
        {t(`crm.field.${name}`)}
      </label>
      <select
        id={`account-filter-${name}`}
        name={name}
        defaultValue={props.exact[name] ?? ''}
        className="h-10 rounded-control border border-line bg-surface px-3 text-sm text-ink"
      >
        <option value="">{t('crm.filter.all')}</option>
        {lists[name].map((item) => (
          <option key={item.key} value={item.key}>
            {item.label}
          </option>
        ))}
      </select>
    </div>
  ));
}
