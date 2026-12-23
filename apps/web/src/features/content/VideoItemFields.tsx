'use client';
// One timeline item in the video editor (T-556): its source (an asset of the project's unit that
// fits the use) or text, colour and role (card or subtitle, T-557), its times in seconds (Persian
// digits accepted), whether it crossfades into the previous item, and buttons to move or remove it.
import { Button, Input } from '@lavin/ui';
import { SelectField } from '../shell/SelectField.tsx';
import { useT } from '../shell/LocaleProvider.tsx';
import type { Asset } from './asset-model.ts';
import { CROSSFADE, TEXT_ROLES, type EditItem, type TextRole } from './video-model.ts';

export interface ItemProps {
  item: EditItem;
  index: number;
  first: boolean;
  choices: Asset[];
  onChange: (next: EditItem) => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
}

function Seconds(props: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <Input
      label={props.label}
      inputMode="decimal"
      value={props.value}
      onChange={(event) => props.onChange(event.target.value)}
    />
  );
}

function TextFields(props: ItemProps) {
  const t = useT();
  const { item } = props;
  return (
    <div className="grid gap-3 sm:grid-cols-[1fr_8rem_10rem]">
      <Input
        label={t('video.cardText')}
        value={item.text}
        maxLength={200}
        onChange={(event) => props.onChange({ ...item, text: event.target.value })}
      />
      <Input
        type="color"
        label={t('video.cardColour')}
        value={item.color}
        onChange={(event) => props.onChange({ ...item, color: event.target.value.toUpperCase() })}
      />
      <SelectField
        label={t('video.textRole')}
        value={item.role}
        options={TEXT_ROLES.map((role) => ({ value: role, label: t(`video.role.${role}`) }))}
        onChange={(role) => props.onChange({ ...item, role: role as TextRole })}
      />
    </div>
  );
}

function SourceField(props: ItemProps) {
  const t = useT();
  const { item } = props;
  if (item.type === 'text') return <TextFields {...props} />;
  const pick = (id: string) => {
    const asset = props.choices.find((choice) => choice.id === id);
    props.onChange({ ...item, asset_id: id, version: asset?.current_version ?? item.version });
  };
  const options = props.choices.map((asset) => ({ value: asset.id, label: asset.title }));
  const known = props.choices.some((asset) => asset.id === item.asset_id);
  const missing =
    item.asset_id && !known ? [{ value: item.asset_id, label: t('video.unknownSource') }] : [];
  const none = item.asset_id ? [] : [{ value: '', label: t('video.pickSource') }];
  return (
    <SelectField
      label={t('video.source')}
      value={item.asset_id}
      options={[...none, ...missing, ...options]}
      onChange={pick}
    />
  );
}

function TimeFields(props: ItemProps) {
  const t = useT();
  const { item } = props;
  const set = (field: keyof EditItem) => (value: string) =>
    props.onChange({ ...item, [field]: value });
  const ranged = item.type === 'clip' || item.type === 'audio';
  const fades = item.crossfade && !props.first;
  return (
    <div className="grid gap-3 sm:grid-cols-4">
      {fades ? null : (
        <Seconds
          label={t(props.first ? 'video.start' : 'video.gap')}
          value={item.gap}
          onChange={set('gap')}
        />
      )}
      {ranged ? <Seconds label={t('video.in')} value={item.in} onChange={set('in')} /> : null}
      {ranged ? <Seconds label={t('video.out')} value={item.out} onChange={set('out')} /> : null}
      {ranged ? null : (
        <Seconds label={t('video.duration')} value={item.duration} onChange={set('duration')} />
      )}
      {item.type === 'audio' ? (
        <Input
          label={t('video.gain')}
          value={item.gain_db}
          onChange={(event) => set('gain_db')(event.target.value)}
        />
      ) : null}
    </div>
  );
}

function Toggles(props: ItemProps) {
  const t = useT();
  const { item } = props;
  return (
    <div className="flex flex-wrap gap-4 text-sm">
      {item.type !== 'audio' && !props.first ? (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={item.crossfade}
            onChange={(event) =>
              props.onChange({
                ...item,
                crossfade: event.target.checked,
                crossfadeSeconds: CROSSFADE,
              })
            }
          />
          {t('video.crossfade')}
        </label>
      ) : null}
      {item.type === 'clip' ? (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={item.muted}
            onChange={(event) => props.onChange({ ...item, muted: event.target.checked })}
          />
          {t('video.muted')}
        </label>
      ) : null}
    </div>
  );
}

export function VideoItemFields(props: ItemProps) {
  const t = useT();
  const legend = t('video.itemLegend', {
    number: props.index + 1,
    type: t(`video.type.${props.item.type}`),
  });
  return (
    <fieldset className="flex flex-col gap-3 rounded-control border border-line bg-surface p-3">
      <legend className="px-1 text-sm font-medium">{legend}</legend>
      <SourceField {...props} />
      <TimeFields {...props} />
      <Toggles {...props} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" onClick={() => props.onMove(-1)}>
          {t('video.up')}
        </Button>
        <Button type="button" variant="secondary" onClick={() => props.onMove(1)}>
          {t('video.down')}
        </Button>
        <Button type="button" variant="secondary" onClick={props.onRemove}>
          {t('video.remove')}
        </Button>
      </div>
    </fieldset>
  );
}
