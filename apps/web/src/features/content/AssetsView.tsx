'use client';
// Asset library (T-314): filter by tag/kind/title (a plain GET form, so the URL is shareable), upload
// for holders of `content.asset.upload`, and the asset list with download and delete.
import { formatDate } from '@lavin/i18n';
import { Bidi, Button, ConfirmButton, DataTable, Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { assetLink, removeAsset } from '../../app/(app)/content/assets/actions.ts';
import { settled } from '../../lib/settled.ts';
import { SelectField } from '../shell/SelectField.tsx';
import { assetProblemText } from './asset-problems.ts';
import { ASSET_KINDS, ratioLabel, sizeLabel, type Asset, type AssetFilter } from './asset-model.ts';
import { AssetUploadForm } from './AssetUploadForm.tsx';
import type { Brand } from './brand-model.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';

export interface AssetsViewProps {
  assets: Asset[];
  filter: AssetFilter;
  brands: Brand[];
  csrf: string;
  canUpload: boolean;
  canDelete: boolean;
}

function FilterForm({ filter }: { filter: AssetFilter }) {
  const t = useT();
  const [kind, setKind] = useState(filter.kind);
  return (
    <form
      method="get"
      aria-label={t('asset.filter.title')}
      className="flex flex-wrap items-end gap-3 rounded-control border border-line bg-surface p-4"
    >
      <Input label={t('asset.tag')} name="tag" defaultValue={filter.tag} maxLength={50} />
      <Input label={t('asset.filter.search')} name="q" defaultValue={filter.q} maxLength={100} />
      <SelectField
        label={t('asset.kind')}
        value={kind}
        options={[
          { value: '', label: t('asset.kind.all') },
          ...ASSET_KINDS.map((value) => ({ value, label: t(`asset.kind.${value}`) })),
        ]}
        onChange={setKind}
      />
      <input type="hidden" name="kind" value={kind} />
      <Button type="submit">{t('asset.filter.submit')}</Button>
    </form>
  );
}

function Licence({ asset }: { asset: Asset }) {
  const t = useT();
  const locale = useLocale();
  if (!asset.licence_expires_at) return <span>{t('asset.licence.open')}</span>;
  const date = formatDate(new Date(asset.licence_expires_at), { locale });
  if (asset.licence_expired)
    return (
      <span className="font-medium text-danger-600">{t('asset.licence.expired', { date })}</span>
    );
  return <span>{t('asset.licence.until', { date })}</span>;
}

interface RowProps {
  asset: Asset;
  canDelete: boolean;
  busy: boolean;
  onDownload: (asset: Asset) => void;
  onDelete: (asset: Asset) => void;
}

function AssetRow({ asset, canDelete, busy, onDownload, onDelete }: RowProps) {
  const t = useT();
  const locale = useLocale();
  return (
    <tr data-testid="asset-row" className="border-t border-line align-top">
      <td className="p-2 font-medium">{asset.title}</td>
      <td>{t(`asset.kind.${asset.kind}`)}</td>
      <td data-testid="asset-tags">{asset.tags.join(t('common.listSeparator'))}</td>
      <td>
        <Bidi dir="ltr">{ratioLabel(asset.file, locale)}</Bidi>
      </td>
      <td>
        <Bidi dir="ltr">{sizeLabel(asset.file?.size_bytes, locale)}</Bidi>
      </td>
      <td>
        <Licence asset={asset} />
      </td>
      <td className="flex gap-2 p-2">
        <Button variant="secondary" disabled={busy} onClick={() => onDownload(asset)}>
          {t('asset.download')}
        </Button>
        {asset.kind === 'video' || asset.kind === 'audio' ? (
          <a className="self-center underline" href={`/content/assets/${asset.id}/transcripts`}>
            {t('asset.transcripts')}
          </a>
        ) : null}
        {canDelete ? (
          <ConfirmButton
            locale={locale}
            disabled={busy}
            question={t('asset.delete.question', { title: asset.title })}
            consequence={t('asset.delete.consequence')}
            action={t('asset.delete')}
            onConfirm={() => onDelete(asset)}
          />
        ) : null}
      </td>
    </tr>
  );
}

function AssetTable(props: Omit<RowProps, 'asset'> & { assets: Asset[] }) {
  const t = useT();
  if (props.assets.length === 0) return <p>{t('asset.empty')}</p>;
  const headings = [
    'asset.name',
    'asset.kind',
    'asset.tags',
    'asset.ratio',
    'asset.size',
    'asset.licence',
    'asset.actions',
  ] as const;
  return (
    <DataTable>
      <caption className="sr-only">{t('asset.title')}</caption>
      <thead>
        <tr>
          {headings.map((key) => (
            <th key={key} scope="col">
              {t(key)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {props.assets.map((asset) => (
          <AssetRow key={asset.id} {...props} asset={asset} />
        ))}
      </tbody>
    </DataTable>
  );
}

function useAssetActions() {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const download = async (asset: Asset) => {
    setBusy(true);
    const outcome = await settled(assetLink(asset.id));
    setBusy(false);
    if (outcome.ok) window.location.assign(outcome.value.url);
    else setNotice(assetProblemText(outcome, t));
  };
  const remove = async (asset: Asset) => {
    setBusy(true);
    const outcome = await settled(removeAsset(asset.id));
    setBusy(false);
    setNotice(outcome.ok ? t('asset.deleted') : assetProblemText(outcome, t));
    router.refresh();
  };
  return { router, busy, notice, download, remove };
}

export function AssetsView(props: AssetsViewProps) {
  const { router, busy, notice, download, remove } = useAssetActions();
  return (
    <div className="flex flex-col gap-4">
      {props.canUpload && props.brands.length > 0 ? (
        <AssetUploadForm
          brands={props.brands}
          csrf={props.csrf}
          onUploaded={() => router.refresh()}
        />
      ) : null}
      <FilterForm filter={props.filter} />
      <p role="status" aria-live="polite">
        {notice}
      </p>
      <AssetTable
        assets={props.assets}
        canDelete={props.canDelete}
        busy={busy}
        onDownload={(asset) => void download(asset)}
        onDelete={(asset) => void remove(asset)}
      />
    </div>
  );
}
