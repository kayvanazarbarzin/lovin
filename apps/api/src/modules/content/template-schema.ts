// Zod shapes of the template studio API (T-317). A layout is the look of every output of the
// template: background, text and accent colours, base font size (pixels in the output) and
// alignment; the size, safe area and text limit come from the channel format setting.
import { normalizePersian } from '@lavin/i18n';
import { z } from 'zod';

export const TEMPLATE_KINDS = ['story', 'carousel', 'post', 'email', 'landing'] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, '#rrggbb expected');
export const templateLayout = z.strictObject({
  background: color,
  text_color: color,
  accent: color,
  font_size: z.int().min(12).max(160),
  align: z.enum(['start', 'center']),
});
export type TemplateLayout = z.infer<typeof templateLayout>;

const name = z.string().trim().min(1).max(200).transform(normalizePersian);
export const templateCreate = z.strictObject({
  brand_id: z.guid(),
  kind: z.enum(TEMPLATE_KINDS),
  name,
  layout: templateLayout,
});
export const templatePatch = z
  .strictObject({ name: name.optional(), layout: templateLayout.optional() })
  .refine((body) => body.name !== undefined || body.layout !== undefined, 'nothing to change');
export const templateQuery = z.object({
  brand_id: z.guid().optional(),
  kind: z.enum(TEMPLATE_KINDS).optional(),
});

export const templateView = z.object({
  id: z.guid(),
  brand_id: z.guid(),
  business_unit_id: z.guid(),
  kind: z.enum(TEMPLATE_KINDS),
  name: z.string(),
  current_version: z.number().int(),
  layout: templateLayout,
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
