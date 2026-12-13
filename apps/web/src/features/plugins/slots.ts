// Plugin UI slots (T-547, ADR-012 §2): what the web app asks the API for, and which page origins it
// will frame. The API decides who sees which frame; this side only refuses an origin that would
// share Lavin's own host (its cookies and storage), and frames only origins in the page's CSP.
import { cache } from 'react';
import { callApi } from '../../lib/api-call.ts';
import { server } from '../../lib/server.ts';
import { framable, type PluginFrameView, type PluginUi, type Slot } from './model.ts';

/** Empty when the API is unreachable or refuses: a page never fails for its plugins. */
export const loadPluginUi = cache(async (): Promise<PluginUi> => {
  const result = await callApi<PluginUi>('/plugins/ui').catch(() => null);
  if (!result?.ok) return { origins: [], nav: [] };
  const { config } = await server();
  const origins = result.value.origins.filter((origin) => framable(origin, config.webUrl));
  return { origins, nav: result.value.nav };
});

export async function loadFrames(slot: Slot, recordId?: string): Promise<PluginFrameView[]> {
  const query = new URLSearchParams({ slot, ...(recordId ? { record_id: recordId } : {}) });
  const [result, ui] = await Promise.all([
    callApi<{ frames: PluginFrameView[] }>(`/plugins/ui/slots?${query.toString()}`).catch(
      () => null,
    ),
    loadPluginUi(),
  ]);
  if (!result?.ok) return [];
  return result.value.frames.filter(
    (frame) => ui.origins.includes(frame.origin) && frame.src.startsWith(`${frame.origin}/`),
  );
}
