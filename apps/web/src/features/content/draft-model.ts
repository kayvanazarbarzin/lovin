// Content draft view model (T-315): API shapes, the formats and block kinds the editor offers, and
// the channel preview checks. Channel limits are code defaults until the template studio (T-317)
// makes channel formats editable; Bale and Telegram use the Bot API limits (4096 characters per
// message, 1024 per media caption, counted in UTF-16 units like `String.length`).
import type { MessageKey } from '@lavin/i18n';

export const FORMATS = [
  'article',
  'landing',
  'email',
  'caption',
  'cta',
  'headline',
  'video_script',
  'call_script',
  'objection_reply',
  'ad_copy',
] as const;
export type DraftFormat = (typeof FORMATS)[number];
export const BLOCK_TYPES = ['heading', 'paragraph', 'list', 'quote', 'cta', 'image'] as const;
export type BlockType = (typeof BLOCK_TYPES)[number];
export const DIRECTIONS = ['auto', 'rtl', 'ltr'] as const;
export type Direction = (typeof DIRECTIONS)[number];
export const BLOCK_TEXT_MAX = 20_000;
export const MAX_BLOCKS = 200;

export interface Block {
  type: BlockType;
  dir: Direction;
  text: string;
  asset_id: string | null;
}
export interface Person {
  id: string;
  display_name: string;
}
export interface Draft {
  id: string;
  brand_id: string;
  business_unit_id: string;
  format: DraftFormat;
  title: string;
  owner_id: string;
  current_version: number;
  version: number;
  updated_at: string;
}
export interface DraftDetail extends Draft {
  blocks: Block[];
  people: Person[];
}
export interface VersionMeta {
  number: number;
  restored_from: number | null;
  created_by: string;
  created_at: string;
}
export interface WordPart {
  op: 'same' | 'added' | 'removed';
  text: string;
}
export type BlockDiff =
  | { op: 'same' | 'added' | 'removed'; block: Block }
  | { op: 'changed'; before: Block; after: Block; words: WordPart[] };
export interface DraftDiff {
  from: number;
  to: number;
  blocks: BlockDiff[];
}
export interface DraftComment {
  id: string;
  version_number: number;
  author_id: string;
  body: string;
  mentions: string[];
  created_at: string;
}

export const blankBlock = (type: BlockType): Block => ({
  type,
  dir: 'auto',
  text: '',
  asset_id: null,
});

/** Moves the block at `index` one place up (-1) or down (+1); out of range = unchanged. */
export function moveBlock(blocks: Block[], index: number, step: -1 | 1): Block[] {
  const target = index + step;
  if (target < 0 || target >= blocks.length) return blocks;
  const next = [...blocks];
  [next[index], next[target]] = [next[target] as Block, next[index] as Block];
  return next;
}

export const CHANNELS = ['bale', 'telegram', 'email', 'story', 'post'] as const;
export type Channel = (typeof CHANNELS)[number];

interface ChannelFormat {
  maxText?: number;
  maxCaption?: number;
  /** Email: the first heading is the subject; longer ones are cut in most inbox lists. */
  maxSubject?: number;
  /** Width / height the image must have, with its label. */
  aspect?: { ratio: number; label: string };
}

export const CHANNEL_FORMATS: Readonly<Record<Channel, ChannelFormat>> = {
  bale: { maxText: 4096, maxCaption: 1024 },
  telegram: { maxText: 4096, maxCaption: 1024 },
  email: { maxSubject: 60 },
  story: { aspect: { ratio: 9 / 16, label: '9:16' } },
  post: { aspect: { ratio: 1, label: '1:1' } },
};

/** The text a channel shows: every non-image block, a blank line between blocks. */
export const previewText = (blocks: Block[]) =>
  blocks
    .filter((block) => block.type !== 'image' && block.text.trim() !== '')
    .map((block) => block.text)
    .join('\n\n');

export interface Warning {
  key: MessageKey;
  params: Record<string, string | number>;
}

const ASPECT_TOLERANCE = 0.02;

/** The channel's text limit; with an image the text is a caption and the caption limit applies. */
export function textLimit(blocks: Block[], channel: Channel): number | undefined {
  const format = CHANNEL_FORMATS[channel];
  const hasImage = blocks.some((block) => block.type === 'image');
  return hasImage ? (format.maxCaption ?? format.maxText) : format.maxText;
}

function textWarnings(blocks: Block[], channel: Channel): Warning[] {
  const format = CHANNEL_FORMATS[channel];
  const length = previewText(blocks).length;
  const max = textLimit(blocks, channel);
  const warnings: Warning[] = [];
  if (max !== undefined && length > max)
    warnings.push({ key: 'draft.preview.tooLong', params: { length, max } });
  const subject = blocks.find((block) => block.type === 'heading')?.text ?? '';
  if (format.maxSubject !== undefined && subject.length > format.maxSubject)
    warnings.push({
      key: 'draft.preview.subjectLong',
      params: { length: subject.length, max: format.maxSubject },
    });
  return warnings;
}

/** Limit and aspect-ratio warnings for one channel; `aspects` = asset id → width/height. */
export function previewWarnings(
  blocks: Block[],
  channel: Channel,
  aspects: ReadonlyMap<string, number | null>,
): Warning[] {
  const format = CHANNEL_FORMATS[channel];
  const warnings = textWarnings(blocks, channel);
  if (!format.aspect) return warnings;
  const images = blocks.filter((block) => block.type === 'image' && block.asset_id);
  if (images.length === 0)
    warnings.push({ key: 'draft.preview.noImage', params: { aspect: format.aspect.label } });
  for (const image of images) {
    const actual = aspects.get(image.asset_id ?? '');
    if (actual == null || Math.abs(actual - format.aspect.ratio) <= ASPECT_TOLERANCE) continue;
    warnings.push({
      key: 'draft.preview.aspect',
      params: { aspect: format.aspect.label, actual: Math.round(actual * 100) / 100 },
    });
  }
  return warnings;
}

/** Writers with own-scope edit see the editor only on their own drafts (the API decides). */
export function canEditDraft(scope: string | undefined, draft: Draft, userId: string | undefined) {
  if (!scope) return false;
  return scope !== 'own' || draft.owner_id === userId;
}
