// Filters of the lead cohort page (T-507): first and last Jalali month of the period, team and
// territory — a plain GET form, so the choice is in the URL and the page works without script.
import type { Locale, Translate } from '@lavin/i18n';
import { monthLabel } from './CohortTable.tsx';
import { recentMonths, type CohortReport, type CohortSelection } from './cohort-model.ts';

const field = 'flex flex-col gap-1 text-sm font-medium';
const control = 'h-10 rounded-control border border-line bg-surface px-3 text-sm';

function Choice(props: {
  name: string;
  label: string;
  value: string;
  options: { value: string; label: string }[];
}) {
  return (
    <label className={field}>
      {props.label}
      <select name={props.name} defaultValue={props.value} className={control}>
        {props.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function CohortFilters(props: {
  selection: CohortSelection;
  options: CohortReport['options'];
  t: Translate;
  locale: Locale;
}) {
  const { selection, options, t, locale } = props;
  const months = recentMonths(24).map((value) => ({ value, label: monthLabel(value, locale) }));
  const all = { value: '', label: t('cohort.filter.all') };
  const named = (items: { id: string; name: string }[]) => [
    all,
    ...items.map((item) => ({ value: item.id, label: item.name })),
  ];
  return (
    <form className="flex flex-wrap items-end gap-2" method="get">
      <Choice name="from" label={t('cohort.filter.from')} value={selection.from} options={months} />
      <Choice name="to" label={t('cohort.filter.to')} value={selection.to} options={months} />
      <Choice
        name="team"
        label={t('cohort.filter.team')}
        value={selection.team ?? ''}
        options={named(options.teams)}
      />
      <Choice
        name="territory"
        label={t('cohort.filter.territory')}
        value={selection.territory ?? ''}
        options={named(options.territories)}
      />
      <button type="submit" className="h-10 rounded-control border border-line px-3 text-sm">
        {t('cohort.filter.apply')}
      </button>
    </form>
  );
}
