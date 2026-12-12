'use client';
// Brand guard of a queued cover (T-519): the palette and font checks the API ran before queuing;
// the logo-safe-area check follows when the worker has placed the text.
import type { MessageKey } from '@lavin/i18n';
import { useT } from '../shell/LocaleProvider.tsx';
import type { CheckStatus, CoverJob } from './cover-model.ts';

const TONE: Record<CheckStatus, string> = {
  fail: 'text-danger-600',
  warn: '',
  pass: 'text-success-600',
};

const REASONS: Record<string, MessageKey> = {
  off_palette: 'cover.reason.offPalette',
  font_not_allowed: 'cover.reason.font',
  no_approved_core: 'cover.reason.noCore',
};

function ReasonText({ code }: { code: string }) {
  const t = useT();
  const key = REASONS[code];
  return key ? t(key) : <bdi>{code}</bdi>;
}

export function CoverChecks({ job }: { job: CoverJob }) {
  const t = useT();
  return (
    <section aria-labelledby="cover-checks" className="flex flex-col gap-2">
      <h2 id="cover-checks" className="text-lg font-semibold">
        {t('cover.checks')}
      </h2>
      <p>{t('cover.queued')}</p>
      <ul className="flex flex-col gap-1">
        {(job.params.checks ?? []).map((check) => (
          <li key={check.key} className="text-sm">
            {t(`cover.check.${check.key}`)} ·{' '}
            <strong className={TONE[check.status]}>{t(`brandguard.status.${check.status}`)}</strong>
            {check.reasons.length > 0 ? (
              <ul className="list-disc ps-6">
                {check.reasons.map((reason, index) => (
                  <li key={`${reason.code}-${index}`}>
                    <ReasonText code={reason.code} />
                    {reason.value ? (
                      <>
                        {': '}
                        <bdi dir="ltr">{reason.value}</bdi>
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
