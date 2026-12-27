// The notice of a page that lost one of its script or style files for good (T-621). It is part of
// every page, hidden. The program is not running when it is needed, so the inline script
// `LOST_FILES` shows it and makes its button load the page again.
import type { Translate } from '@lavin/i18n';
import { Button } from '@lavin/ui';

export function MissingFiles({ t }: { t: Translate }) {
  return (
    <div
      id="missing-files"
      role="alert"
      hidden
      suppressHydrationWarning
      className="sticky top-0 z-50 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-surface px-6 py-3 text-sm text-ink shadow-md not-[[hidden]]:flex"
    >
      <span>{t('missingFiles.text')}</span>
      <Button size="sm" variant="secondary">
        {t('missingFiles.reload')}
      </Button>
    </div>
  );
}
