'use client';
// Knowledge documents the caller may view, with their indexing status and, for holders of
// `ai.knowledge.delete`, a delete button that asks first.
import { formatJalali, formatNumber, t } from '@lavin/i18n';
import { Button, Dialog, Table, type Column } from '@lavin/ui';
import { useState } from 'react';
import type { KnowledgeDocument } from './knowledge-model.ts';

const TIME = { withTime: true, month: 'numeric' } as const;

export interface DocumentsTableProps {
  documents: KnowledgeDocument[];
  canDelete: boolean;
  busy: boolean;
  onDelete: (document: KnowledgeDocument) => void;
}

function Status({ document }: { document: KnowledgeDocument }) {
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

function columns(): Column<KnowledgeDocument>[] {
  return [
    {
      key: 'title',
      header: t('knowledge.column.title'),
      cell: (row) => (
        <a className="text-brand-700 underline" href={`/knowledge/${row.id}`}>
          <bdi>{row.title}</bdi>
        </a>
      ),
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
      cell: (row) => formatNumber(row.version),
    },
    {
      key: 'chunks',
      header: t('knowledge.column.chunks'),
      align: 'end',
      cell: (row) => formatNumber(row.chunk_count),
    },
    {
      key: 'updated',
      header: t('knowledge.column.updated'),
      cell: (row) => formatJalali(new Date(row.updated_at), TIME),
    },
  ];
}

function DeleteDialog(props: {
  target: KnowledgeDocument | null;
  onClose: () => void;
  onDelete: (document: KnowledgeDocument) => void;
}) {
  const { target } = props;
  return (
    <Dialog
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
        columns={props.canDelete ? [...columns(), deleteColumn] : columns()}
      />
      <DeleteDialog
        target={target}
        onClose={() => setTarget(null)}
        onDelete={(document) => props.onDelete(document)}
      />
    </>
  );
}
