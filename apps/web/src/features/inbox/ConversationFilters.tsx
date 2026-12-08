// Inbox filters as a plain GET form: the server reads them from the URL, so they work before
// hydration and survive a reload.
import { getT } from '../../lib/locale.ts';
import { HANDLED_BY, PROVIDERS, type InboxFilters } from './inbox-model.ts';

const FIELD = 'h-10 rounded-control border border-line bg-surface px-3 text-sm text-ink';

async function FilterSelect(props: {
  name: string;
  label: string;
  value: string | undefined;
  options: { value: string; label: string }[];
}) {
  const t = await getT();
  return (
    <label className="flex flex-col gap-1 text-sm font-medium text-ink">
      {props.label}
      <select name={props.name} defaultValue={props.value ?? ''} className={FIELD}>
        <option value="">{t('inbox.filter.all')}</option>
        {props.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export async function ConversationFilters({ filters }: { filters: InboxFilters }) {
  const t = await getT();
  return (
    <form method="get" className="flex flex-wrap items-end gap-3" aria-label={t('inbox.filters')}>
      <FilterSelect
        name="assignee"
        label={t('inbox.filter.assignee')}
        value={filters.assignee}
        options={[
          { value: 'me', label: t('inbox.filter.mine') },
          { value: 'none', label: t('inbox.filter.unassigned') },
        ]}
      />
      <FilterSelect
        name="handled_by"
        label={t('inbox.filter.handledBy')}
        value={filters.handled_by}
        options={HANDLED_BY.map((value) => ({ value, label: t(`inbox.handledBy.${value}`) }))}
      />
      <FilterSelect
        name="provider"
        label={t('inbox.filter.provider')}
        value={filters.provider}
        options={PROVIDERS.map((value) => ({ value, label: t(`inbox.provider.${value}`) }))}
      />
      <label className="flex h-10 items-center gap-2 text-sm text-ink">
        <input type="checkbox" name="breached" value="true" defaultChecked={filters.breached} />
        {t('inbox.filter.breached')}
      </label>
      <button
        type="submit"
        className="h-10 rounded-control border border-line bg-surface px-4 text-sm font-medium text-ink hover:bg-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      >
        {t('inbox.filter.apply')}
      </button>
    </form>
  );
}
