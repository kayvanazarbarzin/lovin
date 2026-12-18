import { describe, expect, it } from 'vitest';
import { badgeText, missingChatId, preferencesFromForm, targetOf } from './model.ts';

const ID = '0b9a6a52-4f0e-4c55-9d3e-6a1f2b3c4d5e';

describe('notification targets (T-568)', () => {
  it('leads each template to its page, built from a UUID only', () => {
    expect(targetOf({ template: 'case.escalated', params: { case_id: ID } })).toBe(
      `/support/cases/${ID}`,
    );
    expect(targetOf({ template: 'content.mentioned', params: { draft_id: ID } })).toBe(
      `/content/drafts/${ID}`,
    );
    expect(targetOf({ template: 'knowledge.gate_failed', params: { document_id: ID } })).toBe(
      `/knowledge/${ID}`,
    );
    expect(targetOf({ template: 'task.mentioned', params: { task_id: ID } })).toBe('/tasks/boards');
  });

  it('has no target for a call, an unknown template or a parameter that is not a UUID', () => {
    expect(targetOf({ template: 'call.monitored', params: {} })).toBeNull();
    expect(targetOf({ template: 'nope', params: { case_id: ID } })).toBeNull();
    expect(targetOf({ template: 'case.escalated', params: { case_id: '//evil.example' } })).toBe(
      null,
    );
    expect(targetOf({ template: 'case.escalated', params: null })).toBeNull();
    expect(targetOf({ template: ['case.escalated'], params: { case_id: ID } })).toBeNull();
  });
});

describe('bell text', () => {
  it('counts in the reader’s digits and stops at 99+', () => {
    expect(badgeText(2, 'fa')).toBe('۲');
    expect(badgeText(2, 'en')).toBe('2');
    expect(badgeText(100, 'fa')).toBe('۹۹+');
  });
});

describe('preference form', () => {
  const form = (entries: Record<string, string>) => {
    const data = new FormData();
    for (const [name, value] of Object.entries(entries)) data.set(name, value);
    return data;
  };

  it('sends every channel; the chat id (Persian digits accepted) only with Bale', () => {
    expect(
      preferencesFromForm(form({ in_app: 'on', bale: 'on', bale_chat_id: ' ۱۲۳۴۵ ' })),
    ).toEqual([
      { channel: 'in_app', enabled: true, address: null },
      { channel: 'email', enabled: false, address: null },
      { channel: 'bale', enabled: true, address: '12345' },
    ]);
  });

  it('flags Bale switched on without a chat id', () => {
    expect(missingChatId(preferencesFromForm(form({ bale: 'on', bale_chat_id: ' ' })))).toBe(true);
    expect(missingChatId(preferencesFromForm(form({ email: 'on' })))).toBe(false);
  });
});
