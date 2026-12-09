// Channel output formats of the template studio (T-317, PRD CNT-009): for each template kind the
// image size (aspect ratio + width), the safe area that text must stay inside (pixels from each
// edge; start/end follow the reading direction) and the most visible characters per image or page.
import { z } from 'zod';

export const CHANNEL_FORMATS_KEY = 'content.channel_formats';

const margin = z.int().min(0).max(2000);
const imageFormat = z.strictObject({
  aspect_ratio: z.string().regex(/^[1-9]\d?:[1-9]\d?$/, 'w:h expected'),
  width: z.int().min(200).max(4096),
  safe_area: z.strictObject({ top: margin, bottom: margin, start: margin, end: margin }),
  max_text: z.int().min(1).max(5000),
});
const pageFormat = z.strictObject({
  width: z.int().min(320).max(2000),
  max_text: z.int().min(1).max(100_000),
});

export type ImageFormat = z.infer<typeof imageFormat>;

/** Pixel height of an image format: width × h / w of its aspect ratio. */
export function imageHeight(format: Pick<ImageFormat, 'aspect_ratio' | 'width'>) {
  const [w = 1, h = 1] = format.aspect_ratio.split(':').map(Number);
  return Math.round((format.width * h) / w);
}

const IMAGE_KINDS = ['story', 'post', 'carousel'] as const;

export const channelFormatsSchema = z
  .strictObject({
    story: imageFormat,
    post: imageFormat,
    carousel: imageFormat.extend({ max_slides: z.int().min(1).max(20) }),
    email: pageFormat,
    landing: pageFormat,
  })
  .superRefine((formats, context) => {
    for (const kind of IMAGE_KINDS) {
      const { safe_area: safe, width } = formats[kind];
      const roomy =
        safe.start + safe.end < width && safe.top + safe.bottom < imageHeight(formats[kind]);
      if (!roomy)
        context.addIssue({ code: 'custom', path: [kind, 'safe_area'], message: 'no room inside' });
    }
  });
export type ChannelFormats = z.infer<typeof channelFormatsSchema>;

export const CHANNEL_FORMATS_DEFAULT: ChannelFormats = {
  story: {
    aspect_ratio: '9:16',
    width: 1080,
    safe_area: { top: 250, bottom: 340, start: 64, end: 64 },
    max_text: 300,
  },
  post: {
    aspect_ratio: '1:1',
    width: 1080,
    safe_area: { top: 80, bottom: 80, start: 80, end: 80 },
    max_text: 600,
  },
  carousel: {
    aspect_ratio: '4:5',
    width: 1080,
    safe_area: { top: 96, bottom: 96, start: 80, end: 80 },
    max_text: 400,
    max_slides: 10,
  },
  email: { width: 600, max_text: 20_000 },
  landing: { width: 1200, max_text: 50_000 },
};
