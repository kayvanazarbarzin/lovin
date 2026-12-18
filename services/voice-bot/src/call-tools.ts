// The tool turns of a call (T-560, ADR-014 §5): case status is told at once; a case or a callback
// is read back and made only after «بله» on the caller's next turn, while «نه» makes nothing. A
// result is spoken from a fixed template with the question whether there is anything else. A tool
// the API refuses (a caller with no contact, among others), or a call without a channel id, goes to
// a person with the tool named as the reason.
import { t } from '@lavin/i18n';
import { uniqueIdOf } from './audiosocket.ts';
import { OPENING } from './brain.ts';
import type { Context } from './call-types.ts';
import { answerOf, caseDone, caseStatusText, readBack, SUBJECT_MAX, type Pending, type Tool } from './tools.ts';

/** Says a sentence made for this call; it stays in the history the agent sees on a hand-off. */
async function speak({ call, options }: Context, text: string) {
  const audio = await options.speech.synthesize(text, call.voice);
  // A hand-off (key 0, the time limit) may have begun while a tool was in flight: say nothing more.
  if (call.ended) return;
  call.out.play(audio);
  call.history.push({ role: 'assistant', content: text });
}

/** The question whether there is anything else, unless this was the last turn. */
const withMore = ({ call }: Context, text: string) =>
  call.turns < call.maxTurns ? `${text} ${t('voiceBot.more')}` : text;

/** The model chose a tool: the status is told, a case or a callback is read back. */
export async function useTool(context: Context, tool: Tool) {
  const { call, options } = context;
  const channelId = uniqueIdOf(call.uuid);
  if (!channelId) return context.handOff(tool);
  try {
    if (tool === 'case_status') {
      return await speak(context, withMore(context, caseStatusText(await options.tools.caseStatus(channelId))));
    }
    const said = call.history.findLast(({ role }) => role === 'user')?.content ?? '';
    call.pending = tool === 'create_case' ? { tool, subject: said.slice(0, SUBJECT_MAX) } : { tool };
    await speak(context, readBack(call.pending));
  } catch (error) {
    options.onError?.(error);
    await context.handOff(tool);
  }
}

/** The caller's answer to a read-back; neither «بله» nor «نه» is an unclear turn (asked again). */
export async function confirmTool(context: Context, transcript: string): Promise<'answer' | 'unclear' | Tool> {
  const { call, options } = context;
  const pending = call.pending as Pending;
  const answer = answerOf(transcript);
  if (!answer) return 'unclear';
  call.pending = undefined;
  try {
    await speak(context, withMore(context, answer === 'no' ? t('voiceBot.cancelled') : await make(context, pending)));
    return 'answer';
  } catch (error) {
    options.onError?.(error);
    await context.handOff(pending.tool);
    return pending.tool;
  }
}

async function make({ call, options }: Context, pending: Pending) {
  const channelId = uniqueIdOf(call.uuid) as string;
  if (pending.tool === 'create_case') return caseDone(await options.tools.createCase(channelId, pending.subject));
  await options.tools.callback(channelId, call.history.slice(OPENING.length));
  return t('voiceBot.callback.done');
}
