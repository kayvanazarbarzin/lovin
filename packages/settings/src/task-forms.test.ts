import { describe, expect, it } from 'vitest';
import { formDataSchema, taskFormsSchema, variableTypes, type TaskForm } from './task-forms.ts';

const form: TaskForm = {
  type: 'object',
  properties: {
    comment: { type: 'string', title: 'توضیح', maxLength: 20 },
    channel: { type: 'string', title: 'کانال', enum: ['site', 'bale'] },
    publishOn: { type: 'string', title: 'تاریخ انتشار', format: 'date' },
    budget: { type: 'integer', title: 'بودجه', minimum: 0 },
    urgent: { type: 'boolean', title: 'فوری' },
  },
  required: ['channel', 'publishOn'],
};

describe('task forms', () => {
  it('accepts valid data and refuses the rest', () => {
    const data = formDataSchema(form);
    expect(data.safeParse({ channel: 'site', publishOn: '2026-12-01', budget: 5 }).success).toBe(
      true,
    );
    expect(data.safeParse({ channel: 'site' }).success).toBe(false); // required date missing
    expect(data.safeParse({ channel: 'tv', publishOn: '2026-12-01' }).success).toBe(false);
    expect(data.safeParse({ channel: 'site', publishOn: '2026-12-01', budget: 1.5 }).success).toBe(
      false,
    );
    expect(data.safeParse({ channel: 'site', publishOn: '2026-12-01', extra: 1 }).success).toBe(
      false,
    );
  });

  it('maps fields to typed Flowable variables', () => {
    expect(variableTypes(form)).toEqual({
      comment: 'string',
      channel: 'string',
      publishOn: 'localDate',
      budget: 'long',
      urgent: 'boolean',
    });
  });

  it('refuses unsupported schemas', () => {
    const bad = (properties: unknown, extra: object = {}) =>
      taskFormsSchema.safeParse({ forms: { 'P:t': { type: 'object', properties, ...extra } } })
        .success;
    expect(bad({ a: { type: 'array', title: 'x' } })).toBe(false);
    expect(bad({ a: { type: 'integer', title: 'x', enum: ['1'] } })).toBe(false);
    expect(bad({ outcome: { type: 'string', title: 'x' } })).toBe(false);
    expect(bad({ a: { type: 'string', title: 'x' } }, { required: ['b'] })).toBe(false);
    expect(taskFormsSchema.safeParse({ forms: { 'P:t': form } }).success).toBe(true);
  });
});
