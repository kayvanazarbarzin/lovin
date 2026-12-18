import { describe, expect, it } from 'vitest';
import { problemKey } from '../../lib/problems.ts';
import type { BoardTask } from './board-model.ts';
import {
  attachmentType,
  dependencyChoices,
  fileSize,
  mentionChoices,
  nameOf,
  relatedHref,
  TASK_PROBLEMS,
  type TaskDetail,
} from './task-model.ts';

const ID = '7f0c6a52-3d6e-4c55-9a9e-2d0b8f1a4c10';
const card = (id: string): BoardTask => ({
  id,
  kind: 'standalone',
  title: id,
  column_id: ID,
  priority: 3,
  due_at: null,
  sla_due_at: null,
  assignee_id: null,
  team_id: null,
  version: 1,
});
const people = [
  { id: 'a', display_name: 'آرش' },
  { id: 'b', display_name: 'بهار' },
];

describe('task page model (T-569)', () => {
  it('links the related record of each known type, and nothing else', () => {
    expect(relatedHref({ type: 'case', id: ID })).toBe(`/support/cases/${ID}`);
    expect(relatedHref({ type: 'deal', id: ID })).toBe(`/crm/deals/${ID}`);
    expect(relatedHref({ type: 'lead', id: ID })).toBe(`/crm/leads/${ID}`);
    expect(relatedHref({ type: 'content_draft', id: ID })).toBe(`/content/drafts/${ID}`);
    expect(relatedHref({ type: 'marketing_campaign', id: ID })).toBe(`/marketing/campaigns/${ID}`);
    expect(relatedHref({ type: 'contact', id: ID })).toBeNull();
    expect(relatedHref({ type: 'case', id: '//evil.example' })).toBeNull();
    expect(relatedHref(undefined)).toBeNull();
  });

  it('names people the card knows and offers everyone but the caller for mentions', () => {
    expect(nameOf(people, 'b')).toBe('بهار');
    expect(nameOf(people, 'z')).toBeNull();
    expect(nameOf(people, null)).toBeNull();
    expect(mentionChoices(people, 'a')).toEqual([{ id: 'b', display_name: 'بهار' }]);
  });

  it('offers the board cards that are neither the card itself nor already linked', () => {
    const detail = { ...card('self'), depends_on: [{ id: 'x', title: 'x', done: false }] };
    const choices = dependencyChoices(detail as TaskDetail, [card('self'), card('x'), card('y')]);
    expect(choices.map((choice) => choice.id)).toEqual(['y']);
  });

  it('shows file sizes in bytes, kilobytes or megabytes in the caller digits', () => {
    expect(fileSize(900, 'fa')).toEqual({ key: 'tasks.attachment.bytes', value: '۹۰۰' });
    expect(fileSize(1500, 'en')).toEqual({ key: 'tasks.attachment.kilobytes', value: '2' });
    expect(fileSize(2.25 * 1024 * 1024, 'en')).toEqual({
      key: 'tasks.attachment.megabytes',
      value: '2.3',
    });
  });

  it('maps the API refusals of the card actions to messages', () => {
    expect(problemKey(TASK_PROBLEMS, { status: 409, code: 'DEPENDENCY_CYCLE' })).toBe(
      'tasks.problem.cycle',
    );
    expect(problemKey(TASK_PROBLEMS, { status: 413, code: 'FILE_TOO_LARGE' })).toBe(
      'knowledge.problem.tooLarge',
    );
    expect(problemKey(TASK_PROBLEMS, { status: 404, code: 'NOT_FOUND' })).toBe('common.notFound');
  });

  it('sends the attachment media type by file name', () => {
    expect(attachmentType('Notes.TXT')).toBe('text/plain');
    expect(attachmentType('scan.jpg')).toBe('image/jpeg');
    expect(attachmentType('run.exe')).toBeNull();
  });
});
