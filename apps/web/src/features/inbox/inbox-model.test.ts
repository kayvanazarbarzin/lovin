import { describe, expect, it } from 'vitest';
import {
  filterQuery,
  matchesFilters,
  readFilters,
  upsertConversation,
  type Conversation,
} from './inbox-model.ts';

const ME = '11111111-1111-4111-8111-111111111111';

function conversation(id: string, patch: Partial<Conversation> = {}): Conversation {
  return {
    id,
    account_id: 'a',
    provider: 'webchat',
    contact_id: null,
    assignee_id: null,
    team_id: null,
    handled_by: 'human',
    tags: [],
    sla_due_at: null,
    sla_breached_at: null,
    last_message_at: '2026-12-04T10:00:00.000Z',
    opened_at: null,
    ai_stopped_at: null,
    merged_into_id: null,
    version: 1,
    ...patch,
  };
}

describe('readFilters', () => {
  it('keeps known values and drops the rest', () => {
    expect(
      readFilters({ assignee: 'me', handled_by: 'x', provider: ['email'], breached: 'true' }),
    ).toEqual({ assignee: 'me', provider: 'email', breached: true });
    expect(filterQuery({ assignee: 'none', breached: true })).toBe('assignee=none&breached=true');
  });
});

describe('matchesFilters', () => {
  it('applies assignee, breach and merge rules', () => {
    expect(matchesFilters(conversation('1', { assignee_id: ME }), { assignee: 'me' }, ME)).toBe(
      true,
    );
    expect(matchesFilters(conversation('1'), { assignee: 'me' }, ME)).toBe(false);
    expect(matchesFilters(conversation('1', { assignee_id: ME }), { assignee: 'none' })).toBe(
      false,
    );
    expect(matchesFilters(conversation('1'), { breached: true })).toBe(false);
    expect(matchesFilters(conversation('1', { merged_into_id: '2' }), {})).toBe(false);
  });
});

describe('upsertConversation', () => {
  const all = () => true;
  it('puts the newest activity first and ignores stale versions', () => {
    const list = [conversation('a'), conversation('b', { last_message_at: null })];
    const newer = conversation('b', { version: 2, last_message_at: '2026-12-04T11:00:00.000Z' });
    const updated = upsertConversation(list, newer, all);
    expect(updated.map((item) => item.id)).toEqual(['b', 'a']);
    const stale = conversation('b', { version: 1, tags: ['old'] });
    expect(upsertConversation(updated, stale, all)).toBe(updated);
  });

  it('drops a conversation that no longer matches', () => {
    const list = [conversation('a'), conversation('b')];
    const updated = upsertConversation(list, conversation('a', { version: 2 }), () => false);
    expect(updated.map((item) => item.id)).toEqual(['b']);
  });
});
