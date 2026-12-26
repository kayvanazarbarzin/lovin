'use client';
// Video editor (T-556, ADR-013 §1): title, frame preset and tracks of one project. Saving sends the
// whole timeline with the version it was read at (412 if someone saved in between); a problem the
// form can see is named with its track and item before anything is sent. Without
// `content.asset.upload` every field is read-only. Renders use the saved timeline.
import { Button, Input } from '@lavin/ui';
import { useState } from 'react';
import { saveVideoProject } from '../../app/(app)/content/videos/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { SelectField } from '../shell/SelectField.tsx';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { useUnsavedWarning } from '../shell/useUnsaved.ts';
import type { Asset } from './asset-model.ts';
import { RENDER_PROBLEMS, VideoRenders } from './VideoRenders.tsx';
import { VideoTrack } from './VideoTrack.tsx';
import {
  editTracks,
  MAX_TRACKS,
  move,
  newKey,
  PRESET_NAMES,
  PRESETS,
  timelineOf,
  type EditTrack,
  type Preset,
  type RenderJob,
  type VideoProject,
} from './video-model.ts';

const SAVE_PROBLEMS = { ...RENDER_PROBLEMS, VERSION_CONFLICT: 'video.problem.stale' } as const;

interface Form {
  title: string;
  preset: Preset;
  tracks: EditTrack[];
}

function useEditor(project: VideoProject) {
  const t = useT();
  const locale = useLocale();
  const [form, setForm] = useState<Form>(() => ({
    title: project.title,
    preset: project.preset,
    tracks: editTracks(project.timeline, locale),
  }));
  const [saved, setSaved] = useState({ version: project.version, dirty: false });
  useUnsavedWarning(saved.dirty);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const update = (patch: Partial<Form>) => {
    setForm({ ...form, ...patch });
    setSaved({ ...saved, dirty: true });
    setNotice('');
  };
  const save = async () => {
    const built = timelineOf(form.tracks);
    if ('problem' in built) {
      const { key, track, item } = built.problem;
      return setNotice(t('video.problemAt', { track: track + 1, item: item + 1, problem: t(key) }));
    }
    setBusy(true);
    const body = { title: form.title, preset: form.preset, timeline: built.timeline };
    const outcome = await settled(
      saveVideoProject({
        id: project.id,
        version: saved.version,
        project: body,
      }),
    );
    setBusy(false);
    if (!outcome.ok) return setNotice(t(problemKey(SAVE_PROBLEMS, outcome)));
    setSaved({ version: outcome.value.version, dirty: false });
    setNotice(t('video.saved'));
  };
  return { form, update, dirty: saved.dirty, busy, notice, save };
}

type Editor = ReturnType<typeof useEditor>;

function Tracks(props: { editor: Editor; assets: Asset[]; unitId: string }) {
  const t = useT();
  const { tracks } = props.editor.form;
  const setTracks = (next: EditTrack[]) => props.editor.update({ tracks: next });
  const add = (kind: EditTrack['kind']) =>
    setTracks([...tracks, { key: newKey(), kind, items: [] }]);
  const full = tracks.length >= MAX_TRACKS;
  return (
    <>
      {tracks.map((track, at) => (
        <VideoTrack
          key={track.key}
          track={track}
          index={at}
          assets={props.assets}
          unitId={props.unitId}
          onChange={(next) => setTracks(tracks.map((entry, i) => (i === at ? next : entry)))}
          onMove={(delta) => setTracks(move(tracks, at, delta))}
          onRemove={() => setTracks(tracks.filter((_, i) => i !== at))}
        />
      ))}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" disabled={full} onClick={() => add('visual')}>
          {t('video.addTrack.visual')}
        </Button>
        <Button type="button" variant="secondary" disabled={full} onClick={() => add('audio')}>
          {t('video.addTrack.audio')}
        </Button>
      </div>
    </>
  );
}

function HeaderFields(props: { editor: Editor; canEdit: boolean }) {
  const t = useT();
  const { form, update } = props.editor;
  return (
    <>
      <legend className="sr-only">{t('video.form')}</legend>
      {props.canEdit ? null : <p className="text-sm">{t('video.readOnly')}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          label={t('video.name')}
          value={form.title}
          maxLength={200}
          onChange={(event) => update({ title: event.target.value })}
        />
        <SelectField
          label={t('video.preset')}
          value={form.preset}
          options={PRESETS.map((value) => ({ value, label: t(PRESET_NAMES[value]) }))}
          onChange={(value) => update({ preset: value as Preset })}
        />
      </div>
    </>
  );
}

export function VideoEditor(props: {
  project: VideoProject;
  renders: RenderJob[];
  assets: Asset[];
  canEdit: boolean;
}) {
  const t = useT();
  const editor = useEditor(props.project);
  return (
    <div className="flex flex-col gap-6">
      <form
        aria-label={t('video.form')}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void editor.save();
        }}
      >
        <fieldset disabled={!props.canEdit} className="flex flex-col gap-4">
          <HeaderFields editor={editor} canEdit={props.canEdit} />
          <Tracks editor={editor} assets={props.assets} unitId={props.project.business_unit_id} />
          {props.canEdit ? (
            <Button type="submit" disabled={editor.busy || !editor.form.title.trim()}>
              {t('video.save')}
            </Button>
          ) : null}
        </fieldset>
        <p role="status" aria-live="polite">
          {editor.notice}
        </p>
      </form>
      <VideoRenders
        projectId={props.project.id}
        renders={props.renders}
        canEdit={props.canEdit}
        dirty={editor.dirty}
      />
    </div>
  );
}
