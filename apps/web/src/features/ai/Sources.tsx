// Clickable citations of a grounded answer: one link per cited document version.
import { t } from '@lavin/i18n';
import { uniqueSources, type Citation } from './chat-model.ts';

export function Sources({ citations }: { citations: Citation[] }) {
  const sources = uniqueSources(citations);
  if (sources.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p className="font-medium text-muted">{t('ai.sources')}</p>
      <ul className="flex flex-wrap gap-2">
        {sources.map((source) => (
          <li key={`${source.document_id}@${source.doc_version}`}>
            <a
              data-testid="citation"
              href={`/knowledge/${source.document_id}`}
              className="text-brand-700 underline focus-visible:outline-2 focus-visible:outline-focus"
            >
              <bdi>{source.title}</bdi>{' '}
              {`(${t('ai.citation.version', { version: source.doc_version })})`}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
