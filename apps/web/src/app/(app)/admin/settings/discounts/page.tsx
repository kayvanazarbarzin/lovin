import { discountApproval, fromDmnXml } from '@lavin/bpmn';
import { DiscountForm } from '../../../../../features/bpm/DiscountForm.tsx';
import { discountKey, readBands } from '../../../../../features/bpm/discount-policy.ts';
import { loadGroups } from '../../../../../features/crm/group-load.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';
import { getT } from '../../../../../lib/locale.ts';

export const dynamic = 'force-dynamic';
type Version = { id: string; key: string; version: number; status: string };

async function policy(session: Awaited<ReturnType<typeof requireSession>>) {
  const path = '/workflows/definitions';
  const list = await apiFetch(session, path);
  if (!list.ok) return null;
  const versions = ((await list.json()) as Version[]).filter((row) => row.key === discountKey);
  const latest = versions.find((row) => row.status === 'pending_approval') ?? versions[0];
  if (!latest) return { bands: readBands(discountApproval), latest, active: undefined };
  const source = await apiFetch(session, path + '/' + latest.id);
  if (!source.ok) return null;
  const table = await fromDmnXml((await source.json()).xml);
  return {
    bands: readBands(table),
    latest,
    active: versions.find((row) => row.status === 'deployed'),
  };
}

export default async function DiscountsPage() {
  const t = await getT();
  const session = await requireSession('/admin/settings/discounts');
  const me = await loadMe();
  if (!me?.permissions['bpm.definition.design']) return <p role="alert">{t('common.forbidden')}</p>;
  // Without the group grant the form asks for group keys; the API checks them on validation.
  const [data, groups] = await Promise.all([
    policy(session).catch(() => null),
    me.permissions['crm.group.view'] ? loadGroups(session) : null,
  ]);
  return (
    <main className="grid max-w-3xl gap-5 p-6">
      <h1 className="text-xl font-semibold">{t('discount.title')}</h1>
      {data?.active && <p>{t('discount.active', { version: data.active.version })}</p>}
      {data?.latest && <p>{t('discount.editing', { version: data.latest.version })}</p>}
      {data?.latest?.status === 'pending_approval' && <p>{t('bpm.designer.requested')}</p>}
      {data?.bands ? (
        <DiscountForm
          key={data.latest?.id + ':' + data.latest?.status}
          initial={data.bands}
          groups={groups?.map((group) => ({ value: group.key, label: group.name })) ?? null}
          canDeploy={!!me.permissions['bpm.definition.deploy']}
          {...(data.latest?.status === 'pending_approval' ? { pendingId: data.latest.id } : {})}
        />
      ) : (
        <p role="alert">{t(data ? 'discount.unsupported' : 'common.error')}</p>
      )}
    </main>
  );
}
