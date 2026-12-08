'use client';
// Knowledge documents the caller may view, with their indexing status and, for holders of
// `ai.knowledge.delete`, a delete button that asks first.
import { formatDate, formatNumber, translator, type Locale } from '@lavin/i18n';
import { Button, Dialog, Table, type Column } from '@lavin/ui';
import { useState } from 'react';
import type { KnowledgeDocument } from './knowledge-model.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';

const TIME = { withTime: true, month: 'numeric' } as const;

export interface DocumentsTableProps {
  documents: KnowledgeDocument[];
  canDelete: boolean;
  busy: boolean;
  onDelete: (document: KnowledgeDocument) => void;
}

function Status({ document }: { document: KnowledgeDocument }) {
  const t = useT();
  return (
    <span className="flex flex-col">
      <span data-testid="knowledge-status">{t(`knowledge.status.${document.status}`)}</span>
      {document.failure_reason ? (
        <bdi dir="ltr" className="text-xs text-danger-600">
          {document.failure_reason}
        </bdi>
      ) : null}
    </span>
  );
}

const DocumentLink = ({ document }: { document: KnowledgeDocument }) => (
  <a className="text-brand-700 underline" href={`/knowledge/${document.id}`}>
    <bdi>{document.title}</bdi>
  </a>
);

function columns(locale: Locale): Column<KnowledgeDocument>[] {
  const t = translator(locale);
  return [
    {
      key: 'title',
      header: t('knowledge.column.title'),
      cell: (row) => <DocumentLink document={row} />,
    },
    {
      key: 'status',
      header: t('knowledge.column.status'),
      cell: (row) => <Status document={row} />,
    },
    {
      key: 'classification',
      header: t('knowledge.classification'),
      cell: (row) => t(`knowledge.classification.${row.classification}`),
    },
    {
      key: 'version',
      header: t('knowledge.column.version'),
      align: 'end',
      cell: (row) => formatNumber(row.version, locale),
    },
    {
      key: 'chunks',
      header: t('knowledge.column.chunks'),
      align: 'end',
      cell: (row) => formatNumber(row.chunk_count, locale),
    },
    {
      key: 'updated',
      header: t('knowledge.column.updated'),
      cell: (row) => formatDate(new Date(row.updated_at), { ...TIME, locale }),
    },
  ];
}

function DeleteDialog(props: {
  target: KnowledgeDocument | null;
  onClose: () => void;
  onDelete: (document: KnowledgeDocument) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const { target } = props;
  return (
    <Dialog
      locale={locale}
      open={target !== null}
      onOpenChange={(open) => !open && props.onClose()}
      title={t('knowledge.delete.title')}
      description={t('knowledge.delete.confirm', { title: target?.title ?? '' })}
    >
      <div className="flex gap-2">
        <Button
          variant="danger"
          onClick={() => {
            if (target) props.onDelete(target);
            props.onClose();
          }}
        >
          {t('knowledge.delete')}
        </Button>
        <Button variant="secondary" onClick={props.onClose}>
          {t('common.cancel')}
        </Button>
      </div>
    </Dialog>
  );
}

export function DocumentsTable(props: DocumentsTableProps) {
  const t = useT();
  const locale = useLocale();
  const [target, setTarget] = useState<KnowledgeDocument | null>(null);
  const deleteColumn: Column<KnowledgeDocument> = {
    key: 'delete',
    header: t('knowledge.column.actions'),
    cell: (row) => (
      <Button variant="secondary" size="sm" disabled={props.busy} onClick={() => setTarget(row)}>
        {t('knowledge.delete')}
      </Button>
    ),
  };
  return (
    <>
      <Table
        caption={t('knowledge.list')}
        rows={props.documents}
        rowKey={(row) => row.id}
        columns={props.canDelete ? [...columns(locale), deleteColumn] : columns(locale)}
        locale={locale}
      />
      <DeleteDialog
        target={target}
        onClose={() => setTarget(null)}
        onDelete={(document) => props.onDelete(document)}
      />
    </>
  );
}
