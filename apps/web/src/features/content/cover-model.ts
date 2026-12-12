// Cover editor view model (T-519, CNT-012): what the form sends to `POST /content/covers`, which
// assets can be a background (images, or a video with a frame time) and which templates fit one —
// the same business unit — plus the brand guard result the API returns with the queued job.
import type { Asset } from './asset-model.ts';
import type { Template } from './template-model.ts';

export const COVER_SIZES = ['story', 'post', 'carousel', 'thumbnail'] as const;
export type CoverSize = (typeof COVER_SIZES)[number];
export const LAYER_MAX = 300;

export interface CoverLayer {
  text: string;
  role: 'title' | 'subtitle';
  color?: string;
}

export interface CoverInput {
  template_id: string;
  background_asset_id: string;
  frame_at?: number;
  layers: CoverLayer[];
  logo: boolean;
  sizes: CoverSize[];
}

export type CheckStatus = 'pass' | 'warn' | 'fail';

export interface CoverCheck {
  key: 'palette' | 'fonts' | 'logo_safe_area';
  status: CheckStatus;
  reasons: { code: string; value?: string }[];
}

export interface CoverJob {
  id: string;
  status: string;
  params: { checks?: CoverCheck[] };
}

export const isBackground = (asset: Asset) => asset.kind === 'image' || asset.kind === 'video';

export const templatesFor = (templates: Template[], background: Asset | undefined) =>
  background
    ? templates.filter((item) => item.business_unit_id === background.business_unit_id)
    : [];

/** The request body; empty layers are left out and the frame time only goes with a video. */
export function coverBody(input: CoverInput, background: Asset | undefined): CoverInput {
  const layers = input.layers
    .map((layer) => ({ ...layer, text: layer.text.trim() }))
    .filter((layer) => layer.text.length > 0);
  const body: CoverInput = { ...input, layers };
  if (background?.kind !== 'video') delete body.frame_at;
  return body;
}

export const canSubmit = (input: CoverInput) =>
  Boolean(input.template_id && input.background_asset_id) &&
  input.sizes.length > 0 &&
  input.layers.some((layer) => layer.text.trim().length > 0);
