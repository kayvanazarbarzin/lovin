'use client';
// A suite's immutable versions (T-410) and the cases of the one chosen with `?version=`.
import { formatNumber } from '@lavin/i18n';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { questionOf, type Case, type SuiteVersion } from './eval-model.ts';

export interface SuiteVersionsProps {
  suiteId: string;
  versions: SuiteVersion[];
  selected: number | null;
  cases: Case[];
}

function CaseTable({ cases, version }: { cases: Case[]; version: number }) {
  const t = useT();
  return (
    <table className="w-full text-sm">
      <caption className="text-start font-semibold">{t('eval.case.list', { version })}</caption>
      <thead>
        <tr className="border-b border-line">
          <th className="p-2 text-start">{t('eval.case.key')}</th>
          <th className="p-2 text-start">{t('eval.case.category')}</th>
          <th className="p-2 text-start">{t('eval.case.question')}</th>
          <th className="p-2 text-start">{t('eval.case.expected')}</th>
        </tr>
      </thead>
      <tbody>
        {cases.map((item) => (
          <tr key={item.key} className="border-b border-line align-top">
            <td className="p-2">
              <bdi dir="ltr">{item.key}</bdi>
            </td>
            <td className="p-2" dir="auto">
              {item.category}
            </td>
            <td className="p-2" dir="auto">
              {questionOf(item.turns)}
            </td>
            <td className="p-2" dir="auto">
              {item.expected}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function SuiteVersions(props: SuiteVersionsProps) {
  const t = useT();
  const locale = useLocale();
  if (props.versions.length === 0) return <p>{t('eval.version.empty')}</p>;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="eval-versions">
      <h2 id="eval-versions" className="text-lg font-semibold">
        {t('eval.version.title')}
      </h2>
      <ul className="flex flex-wrap gap-2">
        {props.versions.map((version) => (
          <li key={version.number}>
            <a
              href={`/eval/suites/${props.suiteId}?version=${version.number}`}
              aria-current={version.number === props.selected ? 'page' : undefined}
              className="block rounded-control border border-line px-3 py-1 text-sm aria-[current=page]:bg-subtle aria-[current=page]:font-semibold"
            >
              {t('eval.version.item', {
                version: version.number,
                cases: formatNumber(version.case_count, locale),
                source: t(`eval.version.source.${version.source}`),
              })}
            </a>
          </li>
        ))}
      </ul>
      {props.selected ? <CaseTable cases={props.cases} version={props.selected} /> : null}
    </section>
  );
}
