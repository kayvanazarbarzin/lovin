// Brand guard of a cover (T-519, CNT-012): palette — every colour the cover draws (the template's
// text and accent colours and each layer's own colour) must be one of the approved Brand Core's
// colours (a brand without an approved core: `warn`); fonts — covers draw with the platform's
// Vazirmatn only, so a layer asking for another font fails; logo safe area — with a logo, no text
// box may enter the logo's corner (checked by the worker, which knows where the text landed).
export type CheckStatus = 'pass' | 'warn' | 'fail';

export interface CoverCheck {
  key: 'palette' | 'fonts' | 'logo_safe_area';
  status: CheckStatus;
  reasons: { code: string; value?: string }[];
}

export const COVER_FONTS = ['Vazirmatn'];

export function paletteCheck(colours: string[], palette: string[] | null): CoverCheck {
  if (!palette) return { key: 'palette', status: 'warn', reasons: [{ code: 'no_approved_core' }] };
  const allowed = new Set(palette.map((hex) => hex.toLowerCase()));
  const off = [...new Set(colours.map((hex) => hex.toLowerCase()))].filter(
    (hex) => !allowed.has(hex),
  );
  return off.length
    ? {
        key: 'palette',
        status: 'fail',
        reasons: off.map((value) => ({ code: 'off_palette', value })),
      }
    : { key: 'palette', status: 'pass', reasons: [] };
}

export function fontCheck(fonts: string[]): CoverCheck {
  const other = fonts.filter((font) => !COVER_FONTS.includes(font));
  return other.length
    ? {
        key: 'fonts',
        status: 'fail',
        reasons: other.map((value) => ({ code: 'font_not_allowed', value })),
      }
    : { key: 'fonts', status: 'pass', reasons: [] };
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The logo's corner at the top of the reading start (right for Persian): a square of 18 % width. */
export function logoZone(width: number): Rect {
  const side = Math.round(width * 0.18);
  return { left: width - side, top: 0, width: side, height: side };
}

const overlaps = (a: Rect, b: Rect) =>
  a.left < b.left + b.width &&
  b.left < a.left + a.width &&
  a.top < b.top + b.height &&
  b.top < a.top + a.height;

export function logoCheck(input: {
  logo: boolean;
  boxes: Rect[];
  width: number;
  size: string;
}): CoverCheck {
  if (!input.logo) return { key: 'logo_safe_area', status: 'pass', reasons: [] };
  const zone = logoZone(input.width);
  return input.boxes.some((box) => overlaps(box, zone))
    ? {
        key: 'logo_safe_area',
        status: 'fail',
        reasons: [{ code: 'text_over_logo', value: input.size }],
      }
    : { key: 'logo_safe_area', status: 'pass', reasons: [] };
}

/** The checks folded per key (the worst status, all reasons). */
export function mergeChecks(checks: CoverCheck[]): CoverCheck[] {
  const rank = { pass: 0, warn: 1, fail: 2 };
  const byKey = new Map<string, CoverCheck>();
  for (const check of checks) {
    const known = byKey.get(check.key);
    byKey.set(
      check.key,
      known
        ? {
            key: check.key,
            status: rank[check.status] > rank[known.status] ? check.status : known.status,
            reasons: [...known.reasons, ...check.reasons],
          }
        : check,
    );
  }
  return [...byKey.values()];
}

export interface CoverSizeParams {
  name: string;
  width: number;
  height: number;
  safe_area: { top: number; bottom: number; start: number; end: number };
}

export interface CoverOverlayInput {
  size: CoverSizeParams;
  layout: { text_color: string; accent: string; font_size: number; align: 'start' | 'center' };
  /** `backdrop`: a translucent dark box behind the text (video subtitles, T-557). */
  layers: { text: string; role: 'title' | 'subtitle'; color?: string; backdrop?: boolean }[];
  logo: boolean;
}

/** Draws one size's text as a transparent PNG; `boxes` are where the text landed. */
export type CoverOverlay = (input: CoverOverlayInput) => Promise<{ png: Buffer; boxes: Rect[] }>;
