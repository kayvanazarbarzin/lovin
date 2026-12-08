// One knowledge document (T-310): the target of a citation link. Out of scope or unknown → the
// API answers 404 (audited) and the page says "not found".
import { formatDate, formatNumber, translator, type MessageKey } from '@lavin/i18n';
import { Bidi } from '@lavin/ui';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import type { KnowledgeDocument } from '../../../../features/knowledge/knowledge-model.ts';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { UUID } from '../../../../lib/api-call.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';
import { getLocale, getT } from '../../../../lib/locale.ts';

export const dynamic = 'force-dynamic';
const TIME = { withTime: true } as const;

async function Fact({ label, children }: { label: MessageKey; children: ReactNode }) {
  const t = await getT();
  return (
    <div className="flex gap-2">
      <dt className="font-medium text-muted">{t(label)}:</dt>
      <dd>{children}</dd>
    </div>
  );
}

export default async function KnowledgeDocumentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const locale = await getLocale();
  const t = translator(locale);
  const { id } = await params;
  const session = await requireSession(`/knowledge/${id}`);
  if (!UUID.test(id)) notFound();
  const response = await apiFetch(session, `/knowledge/documents/${id}`);
  if (response.status === 403) return <Forbidden title="knowledge.title" />;
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error(`knowledge document: ${response.status}`);
  const document = (await response.json()) as KnowledgeDocument;
  return (
    <main className="flex flex-col gap-4 p-6">
      <a href="/knowledge" className="text-sm text-brand-700 underline">
        {t('knowledge.back')}
      </a>
      <h1 className="text-xl font-semibold">
        <bdi>{document.title}</bdi>
      </h1>
      <dl className="flex flex-col gap-2 text-sm">
        <Fact label="knowledge.column.status">{t(`knowledge.status.${document.status}`)}</Fact>
        <Fact label="knowledge.column.version">{formatNumber(document.version, locale)}</Fact>
        <Fact label="knowledge.classification">
          {t(`knowledge.classification.${document.classification}`)}
        </Fact>
        <Fact label="knowledge.fileType">
          <Bidi dir="ltr">{document.file_type ?? '—'}</Bidi>
        </Fact>
        <Fact label="knowledge.column.chunks">{formatNumber(document.chunk_count, locale)}</Fact>
        <Fact label="knowledge.column.updated">
          {formatDate(new Date(document.updated_at), { ...TIME, locale })}
        </Fact>
      </dl>
    </main>
  );
}
