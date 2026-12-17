// Video production limits (T-555, ADR-013 §4): the longest output, the most tracks, the largest
// output (short side, in pixels) and the render minutes a tenant may use per Jalali month. Preview
// and compose jobs both count; the default 0 minutes refuses every render, as STT's budget does.
import { z } from 'zod';

export const CONTENT_VIDEO_LIMITS_KEY = 'content.video_limits';
export const contentVideoLimitsSchema = z.strictObject({
  max_seconds: z.int().min(1).max(600),
  max_tracks: z.int().min(1).max(8),
  max_resolution: z.union([z.literal(360), z.literal(480), z.literal(720), z.literal(1080)]),
  monthly_render_minutes: z.int().min(0).max(100_000),
});
export type ContentVideoLimits = z.infer<typeof contentVideoLimitsSchema>;
export const CONTENT_VIDEO_LIMITS_DEFAULT: ContentVideoLimits = {
  max_seconds: 600,
  max_tracks: 8,
  max_resolution: 1080,
  monthly_render_minutes: 0,
};
