// The plugin frames of one slot (T-547) on a page that hosts it. Nothing at all when no enabled
// plugin declares the slot or the API refuses: the page itself already shows the record or why not.
import { getT } from '../../lib/locale.ts';
import { PluginFrame } from './PluginFrame.tsx';
import type { RecordType, Slot } from './model.ts';
import { loadFrames } from './slots.ts';

export async function PluginSlot(props: { slot: Slot; record?: { type: RecordType; id: string } }) {
  const frames = await loadFrames(props.slot, props.record?.id);
  if (frames.length === 0) return null;
  const t = await getT();
  const heading = `plugin-slot-${props.slot.replace('.', '-')}`;
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-3">
      <h2 id={heading} className="text-lg font-semibold">
        {t(props.slot === 'settings.section' ? 'plugins.settingsTitle' : 'plugins.title')}
      </h2>
      {frames.map((frame) => (
        <PluginFrame
          key={frame.plugin_id}
          frame={frame}
          slot={props.slot}
          record={props.record ?? null}
        />
      ))}
    </section>
  );
}
