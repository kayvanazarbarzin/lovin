// Sales quotas and territories (T-503, SALE-010): territories (sets of customer groups) and the
// quotas of one Jalali year inside the user's team scope; making, editing (territories T-594,
// quotas T-597) and deleting follow `sales.quota.manage`. While the tenant's
// `feature.sales.forecast` flag is off the page says so.
import { jalaliOf, type Locale, type Translate } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { QuotaAdmin } from '../../../../../features/sales/QuotaAdmin.tsx';
import { loadQuotaPage } from '../../../../../features/sales/quota-load.ts';
import { typedNumber, yearText } from '../../../../../features/sales/quota-model.ts';
import { TerritoryAdmin } from '../../../../../features/sales/TerritoryAdmin.tsx';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { getLocale, getT } from '../../../../../lib/locale.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { allows } from '../../../../../lib/navigation.ts';
import { requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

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
            <TerritoryAdmin territories={data.territories} groups={data.groups} manage={manage} />
          </section>
          <section className="flex flex-col gap-3" aria-labelledby="quotas">
            <h2 id="quotas" className="text-lg font-semibold">
              {t('quota.quotas')}
            </h2>
            <YearForm year={year} t={t} locale={locale} />
            <QuotaAdmin quotas={data.quotas} choices={data} year={year} manage={manage} />
          </section>
        </>
      )}
    </main>
  );
}
