'use client';
// RAG diagnostics (T-408, EVL-006) and judge/human agreement (T-409, EVL-007) of a run (T-410).
import { formatNumber, type Locale } from '@lavin/i18n';
import { DataTable } from '@lavin/ui';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import type { Agreement, Diagnostics } from './eval-model.ts';
import { evalProblemText } from './problems.ts';

const DIAGNOSTIC_LABELS = [
  'knowledge_gap',
  'retrieval_miss',
  'stale_source',
  'hallucination',
  'answer_without_source',
] as const;

export type DiagnosticsResult =
  { ok: true; value: Diagnostics } | { ok: false; status: number; code: string };

function DiagnosticsPanel({ result }: { result: DiagnosticsResult }) {
  const t = useT();
  const locale = useLocale();
  if (!result.ok) return <p>{evalProblemText(result, t)}</p>;
  const { value } = result;
  return (
    <DataTable>
      <caption className="text-start font-semibold">
        {t('eval.diagnostics.summary', {
          diagnosed: value.diagnosed,
          skipped: value.not_diagnosed,
        })}
      </caption>
      <thead>
        <tr className="border-b border-line">
          <th scope="col">{t('eval.diagnostics.label')}</th>
          <th scope="col">{t('eval.diagnostics.count')}</th>
          <th scope="col">{t('eval.diagnostics.rootCause')}</th>
        </tr>
      </thead>
      <tbody>
        {DIAGNOSTIC_LABELS.map((label) => (
          <tr key={label} className="border-b border-line">
            <td>{t(`eval.diagnostic.${label}`)}</td>
            <td>{formatNumber(value.counts[label] ?? 0, locale)}</td>
            <td>{formatNumber(value.root_causes[label] ?? 0, locale)}</td>
          </tr>
        ))}
      </tbody>
    </DataTable>
  );
}

const ratio = (value: number | null, locale: Locale) =>
  value === null ? '—' : formatNumber(value, locale);

function AgreementPanel({ agreement }: { agreement: Agreement }) {
  const t = useT();
  const locale = useLocale();
  if (agreement.judges.length === 0) return <p>{t('eval.agreement.none')}</p>;
  return (
    <DataTable data-testid="run-agreement">
      <caption className="text-start font-semibold">{t('eval.agreement.title')}</caption>
      <thead>
        <tr className="border-b border-line">
          <th scope="col">{t('eval.gate.judge')}</th>
          <th scope="col">{t('eval.agreement.pairs')}</th>
          <th scope="col">{t('eval.agreement.rate')}</th>
          <th scope="col">{t('eval.agreement.kappa')}</th>
          <th scope="col">{t('eval.agreement.disagreements')}</th>
        </tr>
      </thead>
      <tbody>
        {agreement.judges.map((row) => (
          <tr key={row.judge} className="border-b border-line">
            <td>{t(`eval.judge.${row.judge}`)}</td>
            <td>{formatNumber(row.pairs, locale)}</td>
            <td>{ratio(row.agreement, locale)}</td>
            <td>{ratio(row.kappa, locale)}</td>
            <td>
              <bdi dir="ltr">{row.disagreements.map((item) => item.case_key).join(', ')}</bdi>
            </td>
          </tr>
        ))}
      </tbody>
    </DataTable>
  );
}

export function RunInsights(props: {
  diagnostics: DiagnosticsResult;
  agreement: Agreement | null;
}) {
  const t = useT();
  return (
    <section className="flex flex-col gap-3" aria-labelledby="eval-insights">
      <h2 id="eval-insights">{t('eval.diagnostics.title')}</h2>
      <DiagnosticsPanel result={props.diagnostics} />
      {props.agreement ? <AgreementPanel agreement={props.agreement} /> : null}
    </section>
  );
}
