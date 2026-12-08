import { describe, expect, it } from 'vitest';
import {
  blankBlock,
  canEditDraft,
  moveBlock,
  previewText,
  previewWarnings,
  type Block,
  type Draft,
} from './draft-model.ts';

const text = (value: string, type: Block['type'] = 'paragraph'): Block => ({
  ...blankBlock(type),
  text: value,
});
const image = (assetId: string): Block => ({ ...blankBlock('image'), asset_id: assetId });
const none = new Map<string, number | null>();

describe('previewText', () => {
  it('joins non-empty text blocks with a blank line and skips images', () => {
    expect(previewText([text('سلام', 'heading'), image('a'), text(' '), text('Lavin')])).toBe(
      'سلام\n\nLavin',
    );
  });
});

describe('previewWarnings', () => {
  it('warns past the Bale message limit, and past the caption limit with an image', () => {
    expect(previewWarnings([text('x'.repeat(4096))], 'bale', none)).toEqual([]);
    expect(previewWarnings([text('x'.repeat(4097))], 'bale', none)).toEqual([
      { key: 'draft.preview.tooLong', params: { length: 4097, max: 4096 } },
    ]);
    const caption = [image('a'), text('x'.repeat(1025))];
    expect(previewWarnings(caption, 'telegram', none)[0]?.params).toEqual({
      length: 1025,
      max: 1024,
    });
  });

  it('warns about a long email subject (first heading)', () => {
    const warnings = previewWarnings([text('ت'.repeat(61), 'heading')], 'email', none);
    expect(warnings).toEqual([
      { key: 'draft.preview.subjectLong', params: { length: 61, max: 60 } },
    ]);
  });

  it('checks image aspect ratios for story and post, unknown ratios pass', () => {
    const aspects = new Map<string, number | null>([
      ['tall', 0.5625],
      ['square', 1],
      ['unknown', null],
    ]);
    expect(previewWarnings([image('tall')], 'story', aspects)).toEqual([]);
    expect(previewWarnings([image('square')], 'story', aspects)).toEqual([
      { key: 'draft.preview.aspect', params: { aspect: '9:16', actual: 1 } },
    ]);
    expect(previewWarnings([image('unknown')], 'post', aspects)).toEqual([]);
    expect(previewWarnings([text('x')], 'post', aspects)).toEqual([
      { key: 'draft.preview.noImage', params: { aspect: '1:1' } },
    ]);
  });
});

describe('moveBlock and canEditDraft', () => {
  it('moves within range only', () => {
    const blocks = [text('a'), text('b')];
    expect(moveBlock(blocks, 0, 1).map((block) => block.text)).toEqual(['b', 'a']);
    expect(moveBlock(blocks, 0, -1)).toBe(blocks);
  });

  it('own scope edits only own drafts', () => {
    const draft = { owner_id: 'u1' } as Draft;
    expect(canEditDraft('own', draft, 'u1')).toBe(true);
    expect(canEditDraft('own', draft, 'u2')).toBe(false);
    expect(canEditDraft('business_unit', draft, 'u2')).toBe(true);
    expect(canEditDraft(undefined, draft, 'u1')).toBe(false);
  });
});
