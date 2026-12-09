'use client';
// Brandguard panel of a draft (T-319, CNT-006): for each version that went to review, the overall
// result and every check with its reasons — what an approver reads before approving. A failed
// version cannot be approved (the server refuses the card move); the panel says so.
import { useT } from '../shell/LocaleProvider.tsx';
import {
  byConcern,
  guardKey,
  type BrandguardCheck,
  type GuardCheck,
  type GuardStatus,
} from './brandguard-model.ts';

const TONE: Record<GuardStatus, string> = {
  fail: 'text-danger-600',
  warn: '',
  pass: 'text-success-600',
};

function CheckRow({ check }: { check: GuardCheck }) {
  const t = useT();
  const label = guardKey('check', check.key);
  return (
    <li className="flex flex-col gap-1 py-1">
      <span className="text-sm">
        {label ? t(label) : <bdi>{check.key}</bdi>} ·{' '}
        <strong className={TONE[check.status]}>{t(`brandguard.status.${check.status}`)}</strong>
      </span>
      {check.reasons.length > 0 ? (
        <ul className="list-disc ps-6 text-sm">
          {check.reasons.map((reason, index) => {
            const text = guardKey('reason', reason.code);
            return (
              <li key={`${reason.code}-${index}`}>
                {text ? t(text) : <bdi>{reason.code}</bdi>}
                {reason.detail ? (
                  <>
                    {': '}
                    <bdi>{reason.detail}</bdi>
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </li>
  );
}

function VersionCheck({ check }: { check: BrandguardCheck }) {
  const t = useT();
  return (
    <li className="flex flex-col gap-2 border-b border-line py-3" data-testid="brandguard-version">
      <span>
        {t('draft.versionNumber', { version: check.version_number })} ·{' '}
        <strong className={TONE[check.status]}>{t(`brandguard.status.${check.status}`)}</strong>
      </span>
      {check.status === 'fail' ? (
        <p className="text-sm text-danger-600">{t('brandguard.blocked')}</p>
      ) : null}
      <ul aria-label={t('brandguard.checks')}>
        {byConcern(check.checks).map((item) => (
          <CheckRow key={item.key} check={item} />
        ))}
      </ul>
    </li>
  );
}

export function DraftBrandguard({ checks }: { checks: BrandguardCheck[] }) {
  const t = useT();
  return (
    <section aria-labelledby="draft-brandguard" className="flex flex-col gap-2">
      <h2 id="draft-brandguard" className="text-lg font-semibold">
        {t('brandguard.title')}
      </h2>
      {checks.length === 0 ? (
        <p className="text-sm text-muted">{t('brandguard.empty')}</p>
      ) : (
        <ul aria-label={t('brandguard.title')}>
          {checks.map((check) => (
            <VersionCheck key={check.version_number} check={check} />
          ))}
        </ul>
      )}
    </section>
  );
}
