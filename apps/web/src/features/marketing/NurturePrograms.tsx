// The nurture programs list and a program's one-line summary (T-515): status, current version
// and how many contacts are in progress or have left.
import type { Translate } from '@lavin/i18n';
import type { NurtureProgram } from './nurture-model.ts';

export function NurtureSummary({ program, t }: { program: NurtureProgram; t: Translate }) {
  return (
    <>
      {t(`nurture.status.${program.status}`)} —{' '}
      {t('nurture.summary', {
        version: program.current_version,
        active: program.enrollments.active,
        exited: program.enrollments.exited,
      })}
    </>
  );
}

export function NurtureList({ programs, t }: { programs: NurtureProgram[]; t: Translate }) {
  return (
    <section className="flex flex-col gap-3" aria-labelledby="nurture-list">
      <h2 id="nurture-list">{t('nurture.list')}</h2>
      {programs.length ? (
        <ul className="flex flex-col gap-2">
          {programs.map((program) => (
            <li
              key={program.id}
              className="rounded-control border border-line bg-surface p-3 text-sm"
            >
              <a
                className="font-semibold underline"
                href={`/marketing/nurture/${program.id}`}
                dir="auto"
              >
                {program.name}
              </a>{' '}
              — <NurtureSummary program={program} t={t} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm">{t('nurture.empty')}</p>
      )}
    </section>
  );
}
