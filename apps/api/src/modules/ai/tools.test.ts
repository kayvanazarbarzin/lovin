import { describe, expect, it } from 'vitest';
import { readToolCall } from './tools.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const CONVERSATION = '00000000-0000-4000-8000-000000000002';

describe('readToolCall', () => {
  it('maps a create_case call to POST /cases with source api and the action reference', () => {
    const raw =
      'بفرمایید: {"tool": "create_case", "arguments": {"title": "خرابی دستگاه", "severity": "high"}}';
    expect(readToolCall(raw, { crm_contact_id: '42' }, ID)).toEqual({
      kind: 'tool',
      tool: 'create_case',
      arguments: { title: 'خرابی دستگاه', severity: 'high' },
      request: {
        method: 'POST',
        path: '/cases',
        body: {
          title: 'خرابی دستگاه',
          severity: 'high',
          source: 'api',
          source_ref: `ai_action:${ID}`,
          crm_contact_id: '42',
        },
      },
    });
  });

  it('takes ids from the context only, and refuses a tool whose context is missing', () => {
    const raw = '{"tool": "handoff", "arguments": {"reason": "درخواست اپراتور"}}';
    expect(readToolCall(raw, {}, ID)).toEqual({
      kind: 'invalid',
      reason: 'AI_TOOL_NEEDS_CONTEXT',
      tool: 'handoff',
    });
    const call = readToolCall(raw, { conversation_id: CONVERSATION }, ID);
    expect(call.kind === 'tool' && call.request.path).toBe(
      `/inbox/conversations/${CONVERSATION}/takeover`,
    );
  });

  it('rejects unknown tools, extra arguments and broken JSON; passes a plain reply', () => {
    expect(readToolCall('{"tool": "drop_table", "arguments": {}}', {}, ID)).toMatchObject({
      kind: 'invalid',
      reason: 'AI_TOOL_CALL_INVALID',
    });
    const extra = '{"tool": "create_task", "arguments": {"title": "x", "assignee_id": "y"}}';
    expect(readToolCall(extra, { board_id: ID }, ID).kind).toBe('invalid');
    expect(readToolCall('{"tool": ', {}, ID).kind).toBe('invalid');
    expect(readToolCall('{"tool": null, "reply": " سلام "}', {}, ID)).toEqual({
      kind: 'reply',
      text: 'سلام',
    });
  });
});
