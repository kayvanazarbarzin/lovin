// /plugins/ui* (T-547, ADR-012 §2 UI slots): the slots a page may host, what a frame needs, and the
// context-token keys a plugin checks.
import { z } from 'zod';

/** Fixed slots; the record ones name the record type their page shows. */
export const SLOTS = [
  'lead.panel',
  'deal.panel',
  'case.panel',
  'settings.section',
  'nav.entry',
] as const;
export type Slot = (typeof SLOTS)[number];
export const RECORD_SLOTS: Partial<Record<Slot, 'lead' | 'deal' | 'case'>> = {
  'lead.panel': 'lead',
  'deal.panel': 'deal',
  'case.panel': 'case',
};

export const slotQuery = z
  .object({ slot: z.enum(SLOTS), record_id: z.uuid().optional() })
  .refine((query) => query.slot in RECORD_SLOTS === (query.record_id !== undefined), {
    message: 'record_id is required for a record panel, and only then',
    path: ['record_id'],
  });

const pluginRef = { plugin_id: z.string(), name: z.string() };

export const uiView = z.object({
  /** Every enabled plugin's page origin in this tenant (the web app's CSP frame-src). */
  origins: z.array(z.string()),
  nav: z.array(z.object(pluginRef)),
});

export const slotFrames = z.object({
  frames: z.array(
    z.object({
      ...pluginRef,
      origin: z.string(),
      src: z.string(),
      token: z.string(),
      expires_at: z.string(),
    }),
  ),
});

export const jwks = z.object({ keys: z.array(z.record(z.string(), z.unknown())) });
