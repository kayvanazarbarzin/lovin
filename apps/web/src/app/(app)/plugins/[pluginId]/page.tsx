// A plugin's own page (T-547, nav.entry): its frame, for a person who holds at least one of the
// plugin's approved permissions (the API decides; anyone else gets "not found").
import { notFound } from 'next/navigation';
import { PluginFrame } from '../../../../features/plugins/PluginFrame.tsx';
import { PLUGIN_ID } from '../../../../features/plugins/model.ts';
import { loadFrames } from '../../../../features/plugins/slots.ts';
import { requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function PluginPage(props: { params: Promise<{ pluginId: string }> }) {
  const { pluginId } = await props.params;
  if (!PLUGIN_ID.test(pluginId)) notFound();
  await requireSession(`/plugins/${pluginId}`);
  const frame = (await loadFrames('nav.entry')).find((entry) => entry.plugin_id === pluginId);
  if (!frame) notFound();
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{frame.name}</h1>
      <PluginFrame frame={frame} slot="nav.entry" record={null} size="page" />
    </main>
  );
}
