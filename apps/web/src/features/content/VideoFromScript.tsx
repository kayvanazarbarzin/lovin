'use client';
// «ساخت ویدئو از این اسکریپت» on a video script draft (T-557): the person picks the frame and an
// image of the unit (or leaves the brand's), the API builds a project from the draft's current
// version — a scene per text block with a card and subtitles over the image — and the editor
// opens on it. An AI version not yet accepted, an empty or too long script, an image that may not
// be used and a tenant without video making are refused with a reason.
import { Button } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { createFromScript } from '../../app/(app)/content/videos/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { SelectField } from '../shell/SelectField.tsx';
import { useT } from '../shell/LocaleProvider.tsx';
import type { Asset } from './asset-model.ts';
import { PRESET_NAMES, PRESETS, type Preset } from './video-model.ts';

const PROBLEMS = {
  AI_VERSION_NOT_ACCEPTED: 'video.script.ai',
  VIDEO_EMPTY: 'video.script.empty',
  SCRIPT_TOO_LONG: 'video.script.tooLong',
  FEATURE_DISABLED: 'video.script.off',
  VIDEO_SOURCE_INVALID: 'video.problem.source',
  MEDIA_TOO_LARGE: 'video.problem.tooLarge',
} as const;

interface ScriptProps {
  draftId: string;
  images: Asset[];
}

function useScriptForm(props: ScriptProps) {
  const t = useT();
  const router = useRouter();
  const [preset, setPreset] = useState<Preset>('9:16');
  const [imageId, setImageId] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const submit = async () => {
    setBusy(true);
    setNotice('');
    const picked = props.images.find((asset) => asset.id === imageId);
    const image = picked ? { asset_id: picked.id, version: picked.current_version } : null;
    const outcome = await settled(createFromScript({ draft_id: props.draftId, preset, image }));
    if (outcome.ok) return router.push(`/content/videos/${outcome.value.id}`);
    setBusy(false);
    setNotice(t(problemKey(PROBLEMS, outcome)));
  };
  return { preset, setPreset, imageId, setImageId, busy, notice, submit };
}

export function VideoFromScript(props: ScriptProps) {
  const t = useT();
  const form = useScriptForm(props);
  const images = props.images.map((asset) => ({ value: asset.id, label: asset.title }));
  return (
    <form
      aria-label={t('video.script.make')}
      className="flex flex-wrap items-end gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void form.submit();
      }}
    >
      <SelectField
        label={t('video.preset')}
        value={form.preset}
        options={PRESETS.map((value) => ({ value, label: t(PRESET_NAMES[value]) }))}
        onChange={(value) => form.setPreset(value as Preset)}
      />
      <SelectField
        label={t('video.script.image')}
        value={form.imageId}
        options={[{ value: '', label: t('video.script.brandImage') }, ...images]}
        onChange={form.setImageId}
      />
      <Button type="submit" disabled={form.busy}>
        {t('video.script.make')}
      </Button>
      <p role="status" aria-live="polite">
        {form.notice}
      </p>
    </form>
  );
}
