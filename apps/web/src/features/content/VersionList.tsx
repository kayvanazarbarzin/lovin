'use client';
// Brand Core versions, newest first: status, date, and the steps each offers — load into the
// editor, approve a draft (a second person) or roll back to an earlier current version.
import { formatDate } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useId } from 'react';
import { stepsFor, type CoreStep, type CoreVersion } from './brand-model.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';

export interface VersionListProps {
  versions: CoreVersion[];
  canManage: boolean;
  busy: boolean;
  onLoad: (version: CoreVersion) => void;
  onStep: (version: CoreVersion, step: CoreStep) => void;
}

function Row(props: VersionListProps & { version: CoreVersion }) {
  const t = useT();
  const locale = useLocale();
  const { version } = props;
  return (
    <tr data-testid="core-version" className="border-b border-line">
      <td className="p-2">{t('brand.core.version', { version: version.number })}</td>
      <td className="p-2" data-testid="core-version-status">
        {t(`brand.status.${version.status}`)}
      </td>
      <td className="p-2">
        {formatDate(new Date(version.created_at), { withTime: true, locale })}
      </td>
      <td className="p-2">
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => props.onLoad(version)}>
            {t('brand.core.load')}
          </Button>
          {stepsFor(version, props.canManage).map((step) => (
            <Button
              key={step}
              size="sm"
              disabled={props.busy}
              onClick={() => props.onStep(version, step)}
            >
              {t(`brand.core.${step}`)}
            </Button>
          ))}
        </div>
      </td>
    </tr>
  );
}

export function VersionList(props: VersionListProps) {
  const t = useT();
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-2">
      <h2 id={titleId} className="font-semibold">
        {t('brand.core.versions')}
      </h2>
      {props.versions.length === 0 ? (
        <p className="text-sm text-muted">{t('brand.core.empty')}</p>
      ) : (
        <table className="w-full text-start text-sm">
          <thead>
            <tr className="border-b border-line">
              <th className="p-2 text-start">{t('brand.core.column.version')}</th>
              <th className="p-2 text-start">{t('brand.core.column.status')}</th>
              <th className="p-2 text-start">{t('brand.core.column.date')}</th>
              <th className="p-2 text-start">{t('brand.core.column.steps')}</th>
            </tr>
          </thead>
          <tbody>
            {props.versions.map((version) => (
              <Row key={version.id} {...props} version={version} />
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
