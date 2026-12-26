'use client';
// Knowledge admin (T-310): upload form for holders of `ai.knowledge.ingest`, the document list
// (re-read from the server every few seconds while a document is still being indexed) and delete.
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { deleteDocument } from '../../app/(app)/knowledge/actions.ts';
import { settled } from '../../lib/settled.ts';
import { problemText } from '../ai/problems.ts';
import { DocumentsTable } from './DocumentsTable.tsx';
import { hasPending, type KnowledgeDocument } from './knowledge-model.ts';
import { UploadForm } from './UploadForm.tsx';
import { useT } from '../shell/LocaleProvider.tsx';

const REFRESH_MS = 3_000;

export interface KnowledgeViewProps {
  documents: KnowledgeDocument[];
  csrf: string;
  teamIds: string[];
  canIngest: boolean;
  canDelete: boolean;
}

export function KnowledgeView(props: KnowledgeViewProps) {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const pending = hasPending(props.documents);
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [pending, router]);
  const remove = async (document: KnowledgeDocument) => {
    setBusy(true);
    const outcome = await settled(deleteDocument(document.id));
    setBusy(false);
    setNotice(outcome.ok ? t('knowledge.deleted') : problemText(outcome, t));
    router.refresh();
  };
  return (
    <div className="flex flex-col gap-4">
      {props.canIngest ? (
        <UploadForm csrf={props.csrf} teamIds={props.teamIds} onUploaded={() => router.refresh()} />
      ) : null}
      <p role="status" className="text-sm text-muted">
        {notice}
      </p>
      <DocumentsTable
        documents={props.documents}
        canDelete={props.canDelete}
        busy={busy}
        onDelete={(document) => void remove(document)}
      />
    </div>
  );
}
