import { describe, expect, it } from 'vitest';
import {
  fixtureAnswers,
  importFile,
  isActive,
  questionOf,
  queueOrder,
  rowErrors,
  runSteps,
  type QueueItem,
} from './eval-model.ts';

const item = (ordinal: number, labelled: boolean): QueueItem => ({
  item_id: `id-${ordinal}`,
  ordinal,
  case_key: `c${ordinal}`,
  status: 'done',
  turns: [],
  expected: '',
  answer: null,
  scores: {},
  labels: labelled ? [{ judge: 'safety', verdict: 'pass', score: null }] : [],
});

describe('run steps', () => {
  it('offer what the status allows and the caller holds', () => {
    const all = { 'eval.run.start': 'tenant', 'eval.run.cancel': 'tenant' };
    expect(runSteps('running', all)).toEqual(['pause', 'cancel']);
    expect(runSteps('paused', all)).toEqual(['resume', 'cancel']);
    expect(runSteps('completed', all)).toEqual(['retry']);
    expect(runSteps('cancelled', all)).toEqual([]);
    expect(runSteps('running', { 'eval.run.start': 'tenant' })).toEqual([]);
  });

  it('poll only while the run is queued or running', () => {
    expect([isActive('queued'), isActive('running'), isActive('paused')]).toEqual([
      true,
      true,
      false,
    ]);
  });
});

describe('imports', () => {
  it('maps CSV and JSON problem paths to rows and columns', () => {
    expect(
      rowErrors([
        { path: '/rows/3/expected', message: 'required' },
        { path: '/cases/0/turns', message: 'last_turn_not_user' },
        { path: '/rows/1/', message: 'invalid_csv' },
        { path: '/rubric/judges', message: 'invalid' },
      ]),
    ).toEqual([
      { row: 3, column: 'expected', code: 'required' },
      { row: 1, column: 'input', code: 'last_turn_not_user' },
      { row: 1, column: '', code: 'invalid_csv' },
    ]);
  });

  it('reads a JSON file of cases and passes CSV text through', () => {
    expect(importFile('cases.csv', 'a,b')).toEqual({ kind: 'csv', text: 'a,b' });
    expect(importFile('Cases.JSON', '[{"key":"c1"}]')).toEqual({
      kind: 'json',
      cases: [{ key: 'c1' }],
    });
    expect(importFile('set.json', '{"cases":[]}')).toEqual({ kind: 'json', cases: [] });
    expect(importFile('set.json', '{"items":[]}')).toBeNull();
    expect(importFile('set.json', 'not json')).toBeNull();
  });

  it('reads recorded answers as text or objects', () => {
    expect(fixtureAnswers('{"c1":"پاسخ","c2":{"text":"دوم","sources":[]}}')).toEqual({
      c1: { text: 'پاسخ' },
      c2: { text: 'دوم', sources: [] },
    });
    expect(fixtureAnswers('{"c1":{"answer":"x"}}')).toBeNull();
    expect(fixtureAnswers('[]')).toBeNull();
    expect(fixtureAnswers('{}')).toBeNull();
  });
});

describe('labelling queue', () => {
  it('puts unlabelled items first, then by case order', () => {
    const ordered = queueOrder([item(1, true), item(3, false), item(2, false)]);
    expect(ordered.map((entry) => entry.ordinal)).toEqual([2, 3, 1]);
  });

  it('shows the last user turn as the question', () => {
    expect(
      questionOf([
        { role: 'user', content: 'اول' },
        { role: 'assistant', content: 'پاسخ' },
        { role: 'user', content: 'دوم' },
      ]),
    ).toBe('دوم');
  });
});
