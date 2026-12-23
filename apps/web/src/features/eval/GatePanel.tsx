'use client';
// A run's regression gate (T-410, PRD EVL-005): the fail-closed verdict with its reasons, each
// judge's mean against the approved baseline, and the items that failed.
import { formatNumber, type Locale, type Translate } from '@lavin/i18n';
import { DataTable } from '@lavin/ui';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import type { Failure, GateJudge, Judge, RunReport } from './eval-model.ts';

const score = (value: number | null, locale: Locale) =>
  value === null ? '—' : formatNumber(Math.round(value * 100) / 100, locale);

function JudgeTable({ judges }: { judges: GateJudge[] }) {
  const t = useT();
  const locale = useLocale();
  return (
    <DataTable>
      <caption className="text-start font-semibold">{t('eval.gate.judges')}</caption>
      <thead>
        <tr className="border-b border-line">
          <th scope="col">{t('eval.gate.judge')}</th>
          <th scope="col">{t('eval.gate.mean')}</th>
          <th scope="col">{t('eval.gate.baseline')}</th>
          <th scope="col">{t('eval.gate.minimum')}</th>
          <th scope="col">{t('eval.gate.result')}</th>
        </tr>
      </thead>
      <tbody>
        {judges.map((row) => (
          <tr key={row.judge} className="border-b border-line">
            <td>{t(`eval.judge.${row.judge}`)}</td>
            <td>{score(row.mean, locale)}</td>
            <td>{score(row.baseline, locale)}</td>
            <td>{score(row.minimum, locale)}</td>
            <td>{t(row.passed ? 'eval.gate.passed' : 'eval.gate.failed')}</td>
          </tr>
        ))}
      </tbody>
    </DataTable>
  );
}

const scoresText = (failure: Failure, t: Translate, locale: Locale) =>
  (Object.entries(failure.scores) as [Judge, number][])
    .map(([judge, value]) => `${t(`eval.judge.${judge}`)}: ${formatNumber(value, locale)}`)
    .join(t('common.listSeparator'));

function FailureTable({ failures }: { failures: Failure[] }) {
  const t = useT();
  const locale = useLocale();
  if (failures.length === 0) return <p>{t('eval.failure.none')}</p>;
  return (
    <DataTable data-testid="run-failures">
      <caption className="text-start font-semibold">{t('eval.failure.title')}</caption>
      <thead>
        <tr className="border-b border-line">
          <th scope="col">{t('eval.case.key')}</th>
          <th scope="col">{t('eval.failure.reason')}</th>
          <th scope="col">{t('eval.failure.scores')}</th>
        </tr>
      </thead>
      <tbody>
        {failures.map((failure) => (
          <tr key={failure.item_id} className="border-b border-line">
            <td>
              <bdi dir="ltr">{failure.case_key}</bdi>
            </td>
            <td>
              <bdi dir="ltr">
                {failure.error_code ?? (failure.critical.join(', ') || failure.outcome)}
              </bdi>
            </td>
            <td>{scoresText(failure, t, locale)}</td>
          </tr>
        ))}
      </tbody>
    </DataTable>
  );
}

export function GatePanel({ report, active }: { report: RunReport; active: boolean }) {
  const t = useT();
  const { gate } = report;
  const verdict = active ? 'eval.gate.pending' : gate.passed ? 'eval.gate.pass' : 'eval.gate.fail';
  return (
    <section className="flex flex-col gap-3" aria-labelledby="eval-gate">
      <h2 id="eval-gate">{t('eval.gate.title')}</h2>
      <p
        data-testid="gate-verdict"
        className={active ? '' : gate.passed ? 'text-success-600' : 'text-danger-600'}
      >
        {t(verdict)}
      </p>
      {active ? null : (
        <ul className="list-inside list-disc text-sm">
          {gate.reasons.map((reason) => (
            <li key={`${reason.code}:${reason.judge ?? ''}`}>
              {t(`eval.reason.${reason.code}`, {
                judge: reason.judge ? t(`eval.judge.${reason.judge}`) : '',
              })}
            </li>
          ))}
        </ul>
      )}
      <JudgeTable judges={gate.judges} />
      <FailureTable failures={report.failures} />
    </section>
  );
}
