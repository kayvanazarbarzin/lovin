'use client';
// Search the synced ERP products and add one to a deal's lines (T-554). A product without a price,
// or already a line, cannot be added: the API prices every line from the ERP on save.
import { formatNumber } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { useState } from 'react';
import { searchErpProducts } from '../../app/(app)/crm/deals/line-actions.ts';
import { settled } from '../../lib/settled.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import type { ErpProduct } from './deal-lines-model.ts';

interface ResultProps {
  product: ErpProduct;
  added: boolean;
  onAdd: (product: ErpProduct) => void;
}

function ProductResult({ product, added, onAdd }: ResultProps) {
  const t = useT();
  const locale = useLocale();
  const note = added
    ? t('dealLines.added')
    : product.price === null
      ? t('dealLines.noPrice')
      : null;
  return (
    <li className="flex items-center justify-between gap-3 border-b border-line py-2 text-sm">
      <span className="flex flex-wrap items-baseline gap-2">
        <bdi>{product.name}</bdi>
        {product.code ? (
          <span className="text-xs text-muted" dir="ltr">
            {product.code}
          </span>
        ) : null}
        {product.price === null ? null : (
          <span className="text-muted">
            {formatNumber(product.price, locale)} <bdi>{product.currency ?? ''}</bdi>
          </span>
        )}
        {note ? <span className="text-xs text-muted">{note}</span> : null}
      </span>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={added || product.price === null}
        aria-label={t('dealLines.addOf', { name: product.name })}
        onClick={() => onAdd(product)}
      >
        {t('dealLines.add')}
      </Button>
    </li>
  );
}

function Results(
  props: { items: ErpProduct[]; chosen: ReadonlySet<string> } & Pick<ResultProps, 'onAdd'>,
) {
  const t = useT();
  if (props.items.length === 0)
    return <p className="text-sm text-muted">{t('dealLines.search.none')}</p>;
  return (
    <ul aria-label={t('dealLines.search.results')}>
      {props.items.map((product) => (
        <ProductResult
          key={product.id}
          product={product}
          added={props.chosen.has(product.id)}
          onAdd={props.onAdd}
        />
      ))}
    </ul>
  );
}

function useSearch() {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<ErpProduct[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  async function search() {
    setBusy(true);
    const outcome = await settled(searchErpProducts(query.trim()));
    setBusy(false);
    setFailed(!outcome.ok);
    setItems(outcome.ok ? outcome.value.items : null);
  }
  return { query, setQuery, items, failed, busy, search };
}

export function ProductPicker(props: { chosen: ReadonlySet<string> } & Pick<ResultProps, 'onAdd'>) {
  const t = useT();
  const { query, setQuery, items, failed, busy, search } = useSearch();
  return (
    <form
      role="search"
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void search();
      }}
    >
      <div className="flex items-end gap-2">
        <Input
          label={t('dealLines.search.label')}
          value={query}
          maxLength={100}
          onChange={(event) => setQuery(event.target.value)}
        />
        <Button type="submit" variant="secondary" disabled={busy}>
          {t('dealLines.search.submit')}
        </Button>
      </div>
      {failed ? (
        <p role="alert" className="text-sm text-danger-600">
          {t('common.error')}
        </p>
      ) : null}
      {items ? <Results items={items} chosen={props.chosen} onAdd={props.onAdd} /> : null}
    </form>
  );
}
