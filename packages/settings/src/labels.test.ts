import { describe, expect, it } from 'vitest';
import { cannedRepliesSchema } from './canned-replies.ts';
import { labelIn, localizedLabel } from './labels.ts';
import { pipelinesSchema } from './pipelines.ts';
import { formIn, taskFormsSchema } from './task-forms.ts';

const label = localizedLabel(10);

describe('localizedLabel', () => {
  it('accepts a plain string (stored before T-352) and { fa, en? }', () => {
    expect(label.parse('جدید')).toBe('جدید');
    expect(label.parse({ fa: 'جدید' })).toEqual({ fa: 'جدید' });
    expect(label.parse({ fa: ' جدید ', en: 'New' })).toEqual({ fa: 'جدید', en: 'New' });
  });

  it('requires Persian and refuses empty, unknown or too long texts', () => {
    expect(label.safeParse({ en: 'New' }).success).toBe(false);
    expect(label.safeParse({ fa: '' }).success).toBe(false);
    expect(label.safeParse({ fa: 'جدید', de: 'Neu' }).success).toBe(false);
    expect(label.safeParse({ fa: 'جدید', en: 'x'.repeat(11) }).success).toBe(false);
    expect(label.safeParse('').success).toBe(false);
  });
});

describe('labelIn', () => {
  it('reads the language asked for, else Persian', () => {
    expect(labelIn({ fa: 'جدید', en: 'New' }, 'en')).toBe('New');
    expect(labelIn({ fa: 'جدید', en: 'New' }, 'fa')).toBe('جدید');
    expect(labelIn({ fa: 'جدید' }, 'en')).toBe('جدید');
    expect(labelIn('جدید', 'en')).toBe('جدید');
  });
});

const transitions = { new: ['won'] };
const legacyPipelines = {
  pipelines: [
    {
      key: 'b2b',
      name: 'فروش سازمانی',
      stages: [
        { id: 'new', name: 'جدید', probability: 10 },
        { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
      ],
      transitions,
    },
  ],
};

describe('pipelinesSchema', () => {
  it('still loads a value saved before T-352, unchanged', () => {
    expect(pipelinesSchema.parse(legacyPipelines)).toEqual(legacyPipelines);
  });

  it('accepts names in both languages, mixed with plain ones', () => {
    const value = structuredClone(legacyPipelines) as unknown as {
      pipelines: { name: unknown; stages: { name: unknown }[] }[];
    };
    const [pipeline] = value.pipelines;
    if (!pipeline?.stages[0]) throw new Error('fixture');
    pipeline.name = { fa: 'فروش سازمانی', en: 'Enterprise sales' };
    pipeline.stages[0].name = { fa: 'جدید', en: 'New' };
    const parsed = pipelinesSchema.parse(value).pipelines[0];
    expect(parsed?.stages.map((stage) => labelIn(stage.name, 'en'))).toEqual(['New', 'موفق']);
  });

  it('refuses a stage name without Persian', () => {
    const value = structuredClone(legacyPipelines) as unknown as {
      pipelines: { stages: { name: unknown }[] }[];
    };
    const stage = value.pipelines[0]?.stages[0];
    if (!stage) throw new Error('fixture');
    stage.name = { en: 'New' };
    expect(pipelinesSchema.safeParse(value).success).toBe(false);
  });
});

describe('task forms', () => {
  const legacy = {
    forms: {
      'review:approve': {
        type: 'object',
        title: 'تأیید',
        properties: { note: { type: 'string', title: 'یادداشت', description: 'دلیل' } },
      },
    },
  };

  it('still loads a form saved before T-352', () => {
    expect(taskFormsSchema.parse(legacy)).toEqual(legacy);
  });

  it('still loads the empty form title and field description the old schema allowed', () => {
    const empty = structuredClone(legacy);
    empty.forms['review:approve'].title = '';
    empty.forms['review:approve'].properties.note.description = '';
    expect(taskFormsSchema.parse(empty)).toEqual(empty);
    expect(
      taskFormsSchema.safeParse({
        forms: {
          'a:b': {
            type: 'object',
            title: { fa: '' },
            properties: legacy.forms['review:approve'].properties,
          },
        },
      }).success,
    ).toBe(false);
  });

  it('gives plain JSON Schema titles in the asked language, Persian where none is set', () => {
    const parsed = taskFormsSchema.parse({
      forms: {
        'review:approve': {
          type: 'object',
          title: { fa: 'تأیید', en: 'Approval' },
          properties: {
            note: { type: 'string', title: { fa: 'یادداشت', en: 'Note' }, description: 'دلیل' },
            score: { type: 'integer', title: { fa: 'امتیاز' } },
          },
        },
      },
    });
    const form = parsed.forms['review:approve'];
    if (!form) throw new Error('fixture');
    expect(formIn(form, 'en')).toEqual({
      type: 'object',
      title: 'Approval',
      properties: {
        note: { type: 'string', title: 'Note', description: 'دلیل' },
        score: { type: 'integer', title: 'امتیاز' },
      },
    });
    expect(formIn(form, 'fa').properties['note']?.title).toBe('یادداشت');
  });
});

describe('cannedRepliesSchema', () => {
  it('loads old titles and accepts titles in both languages; the text stays as written', () => {
    const value = [
      { key: 'hello', title: 'سلام', text: 'سلام، چطور کمک کنم؟' },
      { key: 'bye', title: { fa: 'خداحافظ', en: 'Goodbye' }, text: 'روز خوش' },
    ];
    expect(cannedRepliesSchema.parse(value)).toEqual(value);
    const spaced = [{ key: 'pad', title: ' سلام ', text: 'x' }];
    expect(cannedRepliesSchema.parse(spaced)).toEqual(spaced);
    expect(
      cannedRepliesSchema.safeParse([{ key: 'x', title: { en: 'X' }, text: 'x' }]).success,
    ).toBe(false);
  });
});
