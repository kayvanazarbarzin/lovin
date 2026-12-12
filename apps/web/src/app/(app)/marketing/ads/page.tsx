// Ads (T-505, MKT-008): the ad report per campaign and channel — impressions, clicks, leads, spend,
// CPL, CAC, ROAS — with every figure's data-quality label, under first- or last-touch credit; the
// ad accounts with their ad sets and platform CSV templates; for editors the account and ad set
// forms and the daily-report import. Money shows only inside `analytics.financial.view`. While
// `feature.marketing.ads` is off the page says so.
import type { Locale } from '@lavin/i18n';
import type { Brand } from '../../../../features/content/brand-model.ts';
import { AdAccountList } from '../../../../features/marketing/AdAccountList.tsx';
import { NewAdAccount, NewAdSet } from '../../../../features/marketing/AdForms.tsx';
import { AdReportTable } from '../../../../features/marketing/AdReportTable.tsx';
import type {
  AdAccount,
  AdReport,
  PlatformTemplate,
} from '../../../../features/marketing/ads-model.ts';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { getLocale, getT } from '../../../../lib/locale.ts';
import { loadMe } from '../../../../lib/me.ts';
import { allows } from '../../../../lib/navigation.ts';
import type { Session } from '../../../../lib/auth/store.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

const items = async <T,>(session: Session, path: string) => {
  const response = await apiFetch(session, path);
  return response.ok ? ((await response.json()) as { items: T[] }).items : [];
};

async function loadAds(session: Session, model: string) {
  const platforms = await apiFetch(session, '/marketing/ad-platforms');
  if (platforms.status === 404) return 'disabled' as const;
  if (!platforms.ok) return null;
  const [accounts, report, campaigns] = await Promise.all([
    items<AdAccount>(session, '/marketing/ad-accounts'),
    apiFetch(session, `/reports/marketing/ads?model=${model}`),
    items<{ id: string; name: string }>(session, '/campaigns'),
  ]);
  if (!report.ok) return null;
  const templates = ((await platforms.json()) as { items: PlatformTemplate[] }).items;
  return { templates, accounts, campaigns, report: (await report.json()) as AdReport };
}

function ModelFilter({ model, t }: { model: string; t: T }) {
  return (
    <form className="flex flex-wrap items-end gap-2" method="get">
      <label className="flex flex-col gap-1 text-sm font-medium">
        {t('ads.model')}
        <select
          name="model"
          defaultValue={model}
          className="h-10 rounded-control border border-line bg-surface px-3 text-sm"
        >
          <option value="first_touch">{t('ads.model.first_touch')}</option>
          <option value="last_touch">{t('ads.model.last_touch')}</option>
        </select>
      </label>
      <button type="submit" className="h-10 rounded-control border border-line px-3 text-sm">
        {t('ads.model.apply')}
      </button>
    </form>
  );
}

type Loaded = Exclude<Awaited<ReturnType<typeof loadAds>>, 'disabled' | null>;
type T = Awaited<ReturnType<typeof getT>>;

function Sections(props: { data: Loaded; model: string; canEdit: boolean; units: Unit[] } & View) {
  const { data, t } = props;
  return (
    <>
      <section className="flex flex-col gap-3" aria-labelledby="ads-report">
        <h2 id="ads-report" className="text-lg font-semibold">
          {t('ads.report.title')}
        </h2>
        <ModelFilter model={props.model} t={t} />
        <p className="text-sm">{t('ads.report.note')}</p>
        <AdReportTable report={data.report} t={t} locale={props.locale} />
      </section>
      <section className="flex flex-col gap-3" aria-labelledby="ads-accounts">
        <h2 id="ads-accounts" className="text-lg font-semibold">
          {t('ads.account.title')}
        </h2>
        <AdAccountList {...data} canEdit={props.canEdit} />
        {props.canEdit ? <NewAdAccount units={props.units} /> : null}
        {props.canEdit && data.accounts.length ? (
          <NewAdSet accounts={data.accounts} campaigns={data.campaigns} />
        ) : null}
      </section>
    </>
  );
}

interface View {
  t: T;
  locale: Locale;
}
type Unit = { id: string; name: string };

/** Units for a new account: those of the brands the editor sees (one brand per unit). */
const unitsOf = async (session: Session) =>
  (await items<Brand>(session, '/brands')).map((brand) => ({
    id: brand.business_unit_id,
    name: brand.name,
  }));

export default async function AdsPage(props: { searchParams: Promise<{ model?: string }> }) {
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const session = await requireSession('/marketing/ads');
  const permissions = (await loadMe())?.permissions ?? {};
  if (!allows(permissions, 'marketing.analytics.view')) return <Forbidden title="ads.title" />;
  const requested = (await props.searchParams).model;
  const model = requested === 'last_touch' ? 'last_touch' : 'first_touch';
  const data = await loadAds(session, model);
  const canEdit = allows(permissions, 'marketing.campaign.edit');
  const ready = data && data !== 'disabled';
  const units = canEdit && ready ? await unitsOf(session) : [];
  return (
    <main className="flex max-w-6xl flex-col gap-6 p-6">
      <h1 className="text-xl font-semibold">{t('ads.title')}</h1>
      {ready ? (
        <Sections data={data} model={model} canEdit={canEdit} units={units} t={t} locale={locale} />
      ) : (
        <p role="status">{t(data ? 'ads.disabled' : 'common.error')}</p>
      )}
    </main>
  );
}
