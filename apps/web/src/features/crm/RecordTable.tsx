// A table of accounts or contacts (T-539); the name opens the record. Fields the caller's field
// policy hides are absent and show empty; masked values show as the API sends them.
import { formatDate, type Locale, type Translate } from '@lavin/i18n';
import { Bidi } from '@lavin/ui';
import { LTR_FIELDS, type CrmKind, type CrmRecord, type FieldName, type Shown } from './model.ts';

const COLUMNS: Readonly<Record<CrmKind, readonly FieldName[]>> = {
  accounts: ['name', 'customer_type', 'tier', 'industry', 'province'],
  contacts: ['name', 'phone', 'email'],
};

function Cell(props: { kind: CrmKind; field: FieldName; record: CrmRecord; shown: Shown }) {
  const { kind, field, record } = props;
  const value = props.shown[field] ?? record[field] ?? '';
  if (field === 'name')
    return (
      <a href={`/crm/${kind}/${record.id}`} className="text-brand-700 underline">
        <bdi>{value || '—'}</bdi>
      </a>
    );
  return LTR_FIELDS.has(field) ? <Bidi dir="ltr">{value}</Bidi> : <bdi>{value}</bdi>;
}

function Head({ kind, t }: { kind: CrmKind; t: Translate }) {
  return (
    <thead>
      <tr className="border-b border-line">
        {COLUMNS[kind].map((field) => (
          <th key={field} className="p-2 text-start">
            {t(`crm.field.${field}`)}
          </th>
        ))}
        <th className="p-2 text-start">{t('crm.field.created_at')}</th>
      </tr>
    </thead>
  );
}

export function RecordTable(props: {
  kind: CrmKind;
  records: CrmRecord[];
  caption: string;
  t: Translate;
  locale: Locale;
  /** What a field shows instead of its stored value (labels of list keys, T-536). */
  shown?: (record: CrmRecord) => Shown;
}) {
  const { kind, records, t } = props;
  const shown = props.shown ?? (() => ({}));
  if (records.length === 0) return <p className="text-sm text-muted">{t(`crm.${kind}.none`)}</p>;
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">{props.caption}</caption>
      <Head kind={kind} t={t} />
      <tbody>
        {records.map((record) => (
          <tr key={record.id} className="border-b border-line">
            {COLUMNS[kind].map((field) => (
              <td key={field} className="p-2">
                <Cell kind={kind} field={field} record={record} shown={shown(record)} />
              </td>
            ))}
            <td className="p-2">
              {formatDate(new Date(record.created_at), { locale: props.locale })}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
