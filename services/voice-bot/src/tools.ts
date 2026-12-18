// The voice bot's data tools (T-560, ADR-014 §5; owner 2026-12-18): case status, a complaint case
// and a callback task, each asked of the API as the bot's own service principal for the live call
// (`channel_id`); the API matches the caller by number and acts for that caller only. What the bot
// says about them comes from fixed templates (fa.json), never from the model. Any refusal (a caller
// with no contact, no live call, no callback board) or no answer is an error: the bot hands off.
import { isMessageKey, normalizePersian, t } from '@lavin/i18n';
import type { Message } from './brain.ts';
import { handoffTurns } from './turns.ts';
import type { GatewayOptions } from './speech.ts';

export const TOOLS = ['case_status', 'create_case', 'callback'] as const;
export type Tool = (typeof TOOLS)[number];
/** The API's longest case subject. */
export const SUBJECT_MAX = 200;

export interface CaseLine {
  number: number;
  status: string;
}

export interface BotTools {
  caseStatus(channelId: string): Promise<CaseLine[]>;
  createCase(channelId: string, subject: string): Promise<number>;
  callback(channelId: string, lines: Message[]): Promise<void>;
}

export function apiTools(api: GatewayOptions): BotTools {
  const post = async (path: string, body: object) => {
    const response = await fetch(`${api.baseUrl}/api/v1/cti/calls/bot/${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await api.token()}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5_000),
    });
    const json = response.headers.get('content-type')?.includes('json');
    const answer: unknown = json ? await response.json() : await response.body?.cancel();
    if (response.ok) return answer as Record<string, unknown>;
    const code = String((answer as { code?: unknown } | undefined)?.code ?? '');
    throw new Error(`${path} refused: ${response.status} ${code}`.trim());
  };
  return {
    caseStatus: async (channelId) => (await post('case-status', { channel_id: channelId })).cases as CaseLine[],
    createCase: async (channelId, subject) =>
      (await post('case', { channel_id: channelId, subject: subject.slice(0, SUBJECT_MAX) })).number as number,
    callback: async (channelId, lines) => {
      await post('callback', { channel_id: channelId, turns: handoffTurns(lines) });
    },
  };
}

/** A case number as the caller hears it: Persian digits, no grouping. */
const digits = (value: number) => value.toLocaleString('fa-IR', { useGrouping: false });

const statusWord = (status: string) => {
  const key = `support.case.status.${status}`;
  return isMessageKey(key) ? t(key) : status;
};

export function caseStatusText(cases: CaseLine[]) {
  if (cases.length === 0) return t('voiceBot.cases.none');
  return cases
    .map(({ number, status }) => t('voiceBot.cases.one', { number: digits(number), status: statusWord(status) }))
    .join(' ');
}

export type Pending = { tool: 'create_case'; subject: string } | { tool: 'callback' };

export const readBack = (pending: Pending) =>
  pending.tool === 'create_case'
    ? t('voiceBot.case.readBack', { subject: pending.subject })
    : t('voiceBot.callback.readBack');

export const caseDone = (number: number) => t('voiceBot.case.done', { number: digits(number) });

const YES = new Set(['بله', 'بلی', 'آره', 'آری', 'درسته', 'باشه', 'حتما', 'موافقم', 'اوکی']);
const NO = new Set(['نه', 'نخیر', 'خیر', 'نمیخواهم', 'نمیخوام', 'نیست', 'نکن', 'نکنید']);
/** «بله، لطفاً ثبت کنید» is an answer; a longer turn says something else (and may hold «درسته»). */
const ANSWER_WORDS = 4;

/** «بله» or «نه» in the caller's short answer to a read-back; both, neither or a long turn is no
 * answer (asked again), so nothing is written on a word heard in passing. */
export function answerOf(transcript: string): 'yes' | 'no' | undefined {
  const words = normalizePersian(transcript)
    .replace(/‌/g, '')
    .replace(/[^\p{L}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (words.length > ANSWER_WORDS) return undefined;
  const yes = words.some((word) => YES.has(word));
  const no = words.some((word) => NO.has(word));
  if (yes === no) return undefined;
  return yes ? 'yes' : 'no';
}
