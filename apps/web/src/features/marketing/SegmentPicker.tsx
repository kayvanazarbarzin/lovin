'use client';
// Segment picker of a touchpoint (T-326 over T-322): the saved segments of the touchpoint's channel
// (their current version is what the touchpoint targets) and a preview of who it reaches now —
// matched, allowed and why the rest are left out; the sample shows contact details only where the
// caller may export them (the API leaves them out otherwise).
import { formatNumber } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useState } from 'react';
import { previewSegment } from '../../app/(app)/marketing/actions.ts';
import { settled } from '../../lib/settled.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import type { AudiencePreview, Segment } from './campaign-model.ts';
import { marketingProblemText } from './problems.ts';

export interface SegmentPickerProps {
  segments: Segment[];
  channel: string;
  /** The chosen segment version id, or empty. */
  value: string;
  onChange: (versionId: string) => void;
}

function PreviewResult({ preview }: { preview: AudiencePreview }) {
  const t = useT();
  const locale = useLocale();
  const n = (value: number) => formatNumber(value, locale);
  const left = preview.suppressed;
  return (
    <div data-testid="segment-preview" className="flex flex-col gap-1 text-sm">
      <p>
        {t('marketing.segment.counts', {
          matched: n(preview.matched),
          allowed: n(preview.allowed),
        })}
      </p>
      <p className="text-muted">
        {t('marketing.segment.suppressed', {
          consent: n(left.no_consent),
          optedOut: n(left.opted_out),
          address: n(left.no_address),
          cap: n(left.frequency_cap),
        })}
      </p>
      {preview.sample.length > 0 ? (
        <ul aria-label={t('marketing.segment.sample')}>
          {preview.sample.map((contact) => (
            <li key={contact.id} dir="auto">
              {[contact.name ?? contact.crm_ref, contact.phone, contact.email]
                .filter(Boolean)
                .join(' · ')}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function SegmentPicker(props: SegmentPickerProps) {
  const t = useT();
  const [preview, setPreview] = useState<AudiencePreview | null>(null);
  const [notice, setNotice] = useState('');
  const options = props.segments.filter((segment) => segment.channel === props.channel);
  const chosen = options.find((segment) => segment.segment_version_id === props.value);
  const show = async () => {
    if (!chosen) return;
    setNotice('');
    const outcome = await settled(previewSegment(chosen.id));
    if (!outcome.ok) return setNotice(marketingProblemText(outcome, t));
    setPreview(outcome.value);
  };
  return (
    <div className="flex flex-col gap-2">
      <SelectField
        label={t('marketing.touchpoint.segment')}
        value={props.value}
        options={[
          { value: '', label: t('marketing.segment.none') },
          ...options.map((segment) => ({ value: segment.segment_version_id, label: segment.name })),
        ]}
        onChange={(value) => {
          setPreview(null);
          props.onChange(value);
        }}
      />
      {chosen ? (
        <Button type="button" variant="secondary" size="sm" onClick={() => void show()}>
          {t('marketing.segment.preview')}
        </Button>
      ) : null}
      {preview ? <PreviewResult preview={preview} /> : null}
      <p role="status" aria-live="polite">
        {notice}
      </p>
    </div>
  );
}
