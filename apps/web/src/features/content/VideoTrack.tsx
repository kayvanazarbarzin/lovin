'use client';
// One track of the video editor (T-556): a visual track holds clips, images and text cards drawn
// over the tracks before it; an audio track holds sound. Items play in their order; the track and
// its items can be moved, added and removed.
import { Button } from '@lavin/ui';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import type { Asset } from './asset-model.ts';
import { VideoItemFields } from './VideoItemFields.tsx';
import { choicesFor, move, newItem, type EditTrack, type ItemType } from './video-model.ts';

export interface TrackProps {
  track: EditTrack;
  index: number;
  assets: Asset[];
  unitId: string;
  onChange: (next: EditTrack) => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
}

const ADDS: Record<EditTrack['kind'], ItemType[]> = {
  visual: ['clip', 'image', 'text'],
  audio: ['audio'],
};

function TrackButtons(props: TrackProps & { onAdd: (type: ItemType) => void }) {
  const t = useT();
  return (
    <div className="flex flex-wrap gap-2">
      {ADDS[props.track.kind].map((type) => (
        <Button key={type} type="button" variant="secondary" onClick={() => props.onAdd(type)}>
          {t(`video.add.${type}`)}
        </Button>
      ))}
      <Button type="button" variant="ghost" onClick={() => props.onMove(-1)}>
        {t('video.trackUp')}
      </Button>
      <Button type="button" variant="ghost" onClick={() => props.onMove(1)}>
        {t('video.trackDown')}
      </Button>
      <Button type="button" variant="ghost" onClick={props.onRemove}>
        {t('video.trackRemove')}
      </Button>
    </div>
  );
}

export function VideoTrack(props: TrackProps) {
  const t = useT();
  const locale = useLocale();
  const { track } = props;
  const items = (next: EditTrack['items']) => props.onChange({ ...track, items: next });
  const add = (type: ItemType) =>
    items([...track.items, newItem(type, choicesFor(props.assets, props.unitId, type)[0], locale)]);
  const name = t('video.trackLegend', {
    number: props.index + 1,
    kind: t(`video.kind.${track.kind}`),
  });
  return (
    <section
      aria-label={name}
      className="flex flex-col gap-3 rounded-control border border-line bg-surface p-4"
    >
      <h2 className="font-semibold">{name}</h2>
      {track.items.map((item, at) => (
        <VideoItemFields
          key={item.key}
          item={item}
          index={at}
          first={at === 0}
          choices={choicesFor(props.assets, props.unitId, item.type)}
          onChange={(next) => items(track.items.map((entry, i) => (i === at ? next : entry)))}
          onMove={(delta) => items(move(track.items, at, delta))}
          onRemove={() => items(track.items.filter((_, i) => i !== at))}
        />
      ))}
      <TrackButtons {...props} onAdd={add} />
    </section>
  );
}
