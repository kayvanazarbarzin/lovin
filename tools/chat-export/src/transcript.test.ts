import { describe, expect, it } from 'vitest';
import { indexMarkdown, parseSession, toMarkdown } from './transcript.ts';

const at = '2026-12-18T10:00:00Z';
const transcript = [
  {
    type: 'user',
    origin: { kind: 'human' },
    timestamp: at,
    message: { content: [{ type: 'text', text: 'سلام<system-reminder>hidden</system-reminder>' }] },
  },
  { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'private thought' }] } },
  { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', content: 'PASSWORD=x' }] } },
  { type: 'assistant', message: { content: [{ type: 'text', text: 'Part one' }] } },
  {
    type: 'assistant',
    staysIfReplyIsCut: true,
    message: { content: [{ type: 'thinking', thinking: 'Progress line' }] },
  },
  { type: 'user', origin: { kind: 'task-notification' }, message: { content: 'task done' } },
  { type: 'assistant', message: { content: [{ type: 'text', text: 'Part two' }] } },
  {
    type: 'assistant',
    isSidechain: true,
    message: { content: [{ type: 'text', text: 'subagent' }] },
  },
  {
    type: 'user',
    origin: { kind: 'human' },
    message: {
      content:
        '<command-message>start-task</command-message>\n<command-name>/start-task</command-name>\n<command-args>T-013</command-args>',
    },
  },
  { type: 'ai-title', aiTitle: 'Greeting' },
]
  .map((entry) => JSON.stringify(entry))
  .concat('not json')
  .join('\n');

describe('parseSession', () => {
  it('keeps only typed questions and the text of the answers', () => {
    const session = parseSession('0123456789abcdef', transcript);
    expect(session.title).toBe('Greeting');
    expect(session.startedAt).toBe(at);
    expect(session.turns.map((turn) => [turn.role, turn.text])).toEqual([
      ['question', 'سلام'],
      ['answer', 'Part one\n\nProgress line\n\nPart two'],
      ['question', '`/start-task T-013`'],
    ]);
  });

  it('falls back to the first question as the title', () => {
    const session = parseSession('id', transcript.replace(/.*ai-title.*\n/, ''));
    expect(session.title).toBe('سلام');
  });

  it('leaves tool output, thinking and subagents out of the Markdown', () => {
    const markdown = toMarkdown(parseSession('id', transcript));
    expect(markdown.startsWith('# Greeting\n\n- نشست: `id`\n\n## پرسش')).toBe(true);
    expect(markdown).toContain('Part two');
    expect(markdown).not.toMatch(/PASSWORD|private thought|subagent|hidden|task done/);
  });
});

describe('indexMarkdown', () => {
  it('lists the newest session first and escapes table characters', () => {
    const markdown = indexMarkdown([
      { file: '2026-11-01_0900_aaaaaaaa.md', title: 'old' },
      { file: '2026-12-18_1432_bbbbbbbb.md', title: 'a | b [c]' },
    ]);
    const rows = markdown.split('\n').filter((line) => line.startsWith('| 2026'));
    expect(rows).toEqual([
      '| 2026-12-18 14:32 | [a \\| b \\[c\\]](2026-12-18_1432_bbbbbbbb.md) |',
      '| 2026-11-01 09:00 | [old](2026-11-01_0900_aaaaaaaa.md) |',
    ]);
  });
});
