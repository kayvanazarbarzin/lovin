// The call's lines as the API takes them (T-559 hand-off, T-560 callback): the caller's and the
// bot's, without the model's instructions, the last MAX_TURNS of them, each cut to MAX_TEXT.
import type { Message } from './brain.ts';

const ROLES = { user: 'caller', assistant: 'bot' } as const;
const MAX_TURNS = 24;
const MAX_TEXT = 2_000;

/** The turns the agent sees: the caller's and the bot's lines, the last MAX_TURNS of them. */
export function handoffTurns(lines: Message[]) {
  return lines
    .flatMap(({ role, content }) =>
      role === 'system' || !content.trim() ? [] : [{ role: ROLES[role], text: content.slice(0, MAX_TEXT) }],
    )
    .slice(-MAX_TURNS);
}
