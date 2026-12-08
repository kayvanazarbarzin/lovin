'use client';
// Prompt versions grouped by key; each version links to its detail (`?id=`).
import { groupByKey, type PromptVersion } from './prompt-model.ts';
import { useT } from '../shell/LocaleProvider.tsx';

export function PromptList(props: { versions: PromptVersion[]; selectedId: string | undefined }) {
  const t = useT();
  const groups = groupByKey(props.versions);
  if (groups.length === 0) return <p className="text-sm text-muted">{t('ai.prompt.empty')}</p>;
  return (
    <nav aria-label={t('ai.prompt.list')} className="flex flex-col gap-4">
      {groups.map(([key, versions]) => (
        <section key={key} className="flex flex-col gap-1">
          <h2 className="text-sm font-semibold">
            <bdi dir="ltr">{key}</bdi>
          </h2>
          <ul className="flex flex-col gap-1">
            {versions.map((version) => (
              <li key={version.id}>
                <a
                  data-testid="prompt-version"
                  href={`/admin/ai/prompts?id=${version.id}`}
                  aria-current={version.id === props.selectedId ? 'page' : undefined}
                  className="flex justify-between gap-2 rounded-control px-2 py-1 text-sm hover:bg-subtle focus-visible:outline-2 focus-visible:outline-focus aria-[current=page]:bg-subtle aria-[current=page]:font-semibold"
                >
                  <span>{t('ai.prompt.version', { version: version.version })}</span>
                  <span>{t(`ai.prompt.status.${version.status}`)}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}
