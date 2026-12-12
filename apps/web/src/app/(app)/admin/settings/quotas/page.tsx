// Sales quotas and territories (T-503, SALE-010): territories (sets of customer groups) and the
// quotas of one Jalali year inside the user's team scope; making and deleting follow
// `sales.quota.manage`. While the tenant's `feature.sales.forecast` flag is off the page says so.
import { jalaliOf, type Locale, type Translate } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { QuotaForm } from '../../../../../features/sales/QuotaForm.tsx';
import { loadQuotaPage, type QuotaPageData } from '../../../../../features/sales/quota-load.ts';
import {
  amountText,
  periodLabel,
  typedNumber,
  yearText,
  type Quota,
} from '../../../../../features/sales/quota-model.ts';
import { RemoveButton, TerritoryForm } from '../../../../../features/sales/TerritoryForm.tsx';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { getLocale, getT } from '../../../../../lib/locale.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { allows } from '../../../../../lib/navigation.ts';
import { requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';
const cell = 'p-2 text-start align-top';

function TerritoryTable(props: { data: QuotaPageData; t: Translate; manage: boolean }) {
  const { data, t } = props;
  if (!data.territories.length) return <p className="text-sm">{t('quota.territory.empty')}</p>;
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-line">
          <th className={cell}>{t('quota.territory.name')}</th>
          <th className={cell}>{t('quota.territory.groups')}</th>
          {props.manage ? <th className={cell}>{t('quota.actions')}</th> : null}
        </tr>
      </thead>
      <tbody>
        {data.territories.map((territory) => (
          <tr key={territory.id} className="border-b border-line">
            <td className={cell}>{territory.name}</td>
            <td className={cell}>
              {territory.groups.map((group) => group.name).join(t('common.listSeparator'))}
            </td>
            {props.manage ? (
              <td className={cell}>
                <RemoveButton
                  kind="territories"
                  id={territory.id}
                  version={territory.version}
                  name={territory.name}
                />
              </td>
            ) : null}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function QuotaRow(props: { quota: Quota; t: Translate; locale: Locale; manage: boolean }) {
  const { quota, t, locale } = props;
  const owner = `${t(`quota.ownerType.${quota.owner_type}`)}: ${quota.owner_name ?? '—'}`;
  const period = periodLabel(quota.period, t, locale);
  return (
    <tr className="border-b border-line">
      <td className={cell}>{owner}</td>
      <td className={cell}>{quota.team_name}</td>
      <td className={cell}>{period}</td>
      <td className={cell}>{amountText(quota.target_amount, quota.currency, locale)}</td>
      {props.manage ? (
        <td className={cell}>
          <RemoveButton kind="quotas" id={quota.id} version={quota.version} name={owner} />
        </td>
      ) : null}
    </tr>
  );
}

function QuotaTable(props: { quotas: Quota[]; t: Translate; locale: Locale; manage: boolean }) {
  const { t } = props;
  if (!props.quotas.length) return <p className="text-sm">{t('quota.empty')}</p>;
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-line">
          <th className={cell}>{t('quota.owner')}</th>
          <th className={cell}>{t('quota.team')}</th>
          <th className={cell}>{t('quota.period')}</th>
          <th className={cell}>{t('quota.target')}</th>
          {props.manage ? <th className={cell}>{t('quota.actions')}</th> : null}
        </tr>
      </thead>
      <tbody>
        {props.quotas.map((quota) => (
          <QuotaRow
            key={quota.id}
            quota={quota}
            t={t}
            locale={props.locale}
            manage={props.manage}
          />
        ))}
      </tbody>
    </table>
  );
}

function YearForm(props: { year: number; t: Translate; locale: Locale }) {
  const { t } = props;
  return (
    <form method="get" className="flex flex-wrap items-end gap-2">
      <Input
        label={t('quota.year')}
        name="year"
        inputMode="numeric"
        defaultValue={yearText(props.year, props.locale)}
      />
      <Button type="submit" variant="secondary">
        {t('quota.show')}
      </Button>
    </form>
  );
}

function yearOf(text: string | undefined) {
  const year = typedNumber(text ?? '');
  return Number.isInteger(year) && year >= 1300 && year <= 1600 ? year : jalaliOf(new Date()).year;
}

export default async function QuotasPage(props: { searchParams: Promise<{ year?: string }> }) {
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const session = await requireSession('/admin/settings/quotas');
  const permissions = (await loadMe())?.permissions ?? {};
  if (!allows(permissions, 'sales.quota.view')) return <Forbidden title="quota.title" />;
  const manage = allows(permissions, 'sales.quota.manage');
  const year = yearOf((await props.searchParams).year);
  const groups = manage && allows(permissions, 'crm.group.view');
  const data = await loadQuotaPage(session, { year, manage, groups });
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <h1 className="text-xl font-semibold">{t('quota.title')}</h1>
      {data === 'disabled' || !data ? (
        <p role="status">{t(data ? 'quota.disabled' : 'common.error')}</p>
      ) : (
        <>
          <section className="flex flex-col gap-3" aria-labelledby="territories">
            <h2 id="territories" className="text-lg font-semibold">
              {t('quota.territories')}
            </h2>
            <TerritoryTable data={data} t={t} manage={manage} />
            {manage && data.groups.length ? <TerritoryForm groups={data.groups} /> : null}
            {manage && !data.groups.length ? (
              <p className="text-sm text-muted">{t('quota.territory.noGroups')}</p>
            ) : null}
          </section>
          <section className="flex flex-col gap-3" aria-labelledby="quotas">
            <h2 id="quotas" className="text-lg font-semibold">
              {t('quota.quotas')}
            </h2>
            <YearForm year={year} t={t} locale={locale} />
            <QuotaTable quotas={data.quotas} t={t} locale={locale} manage={manage} />
            {manage ? <QuotaForm choices={data} year={year} /> : null}
          </section>
        </>
      )}
    </main>
  );
}
