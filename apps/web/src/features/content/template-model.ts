// Template studio and renders on the web (T-317): the shapes the content API returns and the
// starting layout of a new template. Sizes, safe areas and text limits are channel settings
// (`content.channel_formats`), not template fields.
export const TEMPLATE_KINDS = ['story', 'carousel', 'post', 'email', 'landing'] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];
export const TEMPLATE_NAME_MAX = 200;
export const FONT_SIZE = { min: 12, max: 160 } as const;
const COLOR = /^#[0-9a-f]{6}$/iu;

export interface TemplateLayout {
  background: string;
  text_color: string;
  accent: string;
  font_size: number;
  align: 'start' | 'center';
}

export interface Template {
  id: string;
  brand_id: string;
  business_unit_id: string;
  kind: TemplateKind;
  name: string;
  current_version: number;
  layout: TemplateLayout;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface RenderFile {
  number: number;
  media_type: string;
  width: number | null;
  height: number | null;
  size: number;
}

export interface Render {
  id: string;
  draft_id: string;
  version_number: number;
  template_id: string;
  template_version: number;
  kind: TemplateKind;
  status: 'queued' | 'running' | 'done' | 'failed';
  error: 'TEXT_OUTSIDE_SAFE_AREA' | 'RENDER_FAILED' | null;
  files: RenderFile[];
  requested_by: string;
  created_at: string;
  updated_at: string;
}

/** Image kinds start with a large font (pixels in a 1080-wide image), pages with body text size. */
export function defaultLayout(kind: TemplateKind): TemplateLayout {
  const page = kind === 'email' || kind === 'landing';
  return {
    background: page ? '#ffffff' : '#0f3d3e',
    text_color: page ? '#1f2933' : '#ffffff',
    accent: '#f2a541',
    font_size: page ? 16 : 48,
    align: 'start',
  };
}

export function isLayout(value: TemplateLayout) {
  return (
    typeof value === 'object' &&
    value !== null &&
    [value.background, value.text_color, value.accent].every(
      (color) => typeof color === 'string' && COLOR.test(color),
    ) &&
    Number.isInteger(value.font_size) &&
    value.font_size >= FONT_SIZE.min &&
    value.font_size <= FONT_SIZE.max &&
    (value.align === 'start' || value.align === 'center')
  );
}

export const isPending = (render: Render) =>
  render.status === 'queued' || render.status === 'running';
