'use client';
// Short links of one touchpoint (T-326 over T-321): each link with its target and human clicks
// (bots counted apart) and, for editors, a form to shorten a target URL; the API adds the UTM.
import { formatNumber } from '@lavin/i18n';
import { Input } from '@lavin/ui';
import { useState } from 'react';
import { addShortLink } from '../../app/(app)/marketing/actions.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import type { ShortLink } from './campaign-model.ts';
import { FormShell, useAction } from './FormShell.tsx';

export interface ShortLinksProps {
  campaignId: string;
  touchpointId: string;
  links: ShortLink[];
  canEdit: boolean;
  onDone: () => void;
}

function NewLink(props: ShortLinksProps) {
  const t = useT();
  const [target, setTarget] = useState('');
  const action = useAction();
  const ids = { campaignId: props.campaignId, touchpointId: props.touchpointId };
  const save = () =>
    action.run(
      () => addShortLink({ ...ids, targetUrl: target }),
      () => {
        setTarget('');
        props.onDone();
      },
    );
  return (
    <FormShell
      inline
      label={t('marketing.link.new')}
      submit={t('marketing.link.create')}
      busy={action.busy}
      notice={action.notice}
      onSubmit={() => void save()}
    >
      <Input
        label={t('marketing.link.target')}
        type="url"
        required
        dir="ltr"
        maxLength={2000}
        placeholder="https://"
        value={target}
        onChange={(event) => setTarget(event.target.value)}
      />
    </FormShell>
  );
}

export function ShortLinks(props: ShortLinksProps) {
  const t = useT();
  const locale = useLocale();
  return (
    <div className="flex flex-col gap-2">
      {props.links.length > 0 ? (
        <ul className="flex flex-col gap-1" aria-label={t('marketing.link.list')}>
          {props.links.map((link) => (
            <li key={link.id} data-testid="short-link" className="text-sm">
              <a href={link.url} dir="ltr" className="text-brand-700 underline">
                {link.url}
              </a>{' '}
              ·{' '}
              {t('marketing.link.clicks', {
                clicks: formatNumber(link.clicks, locale),
                bots: formatNumber(link.bot_clicks, locale),
              })}
              <bdi dir="ltr" className="block text-muted">
                {link.target_url}
              </bdi>
            </li>
          ))}
        </ul>
      ) : null}
      {props.canEdit ? <NewLink {...props} /> : null}
    </div>
  );
}
