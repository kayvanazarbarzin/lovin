// The bot's answer for one caller turn (ADR-014 §2): the AI gateway's chat model, streamed. The
// model's first line names the action (one of the owner's four tools, or a plain answer); the
// lines after it are what the bot says, cut into sentences as they arrive so speech starts early.
import type { GatewayOptions } from './speech.ts';

export const ACTIONS = ['answer', 'case_status', 'create_case', 'callback', 'handoff'] as const;
export type Action = (typeof ACTIONS)[number];

export interface Message {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

const SYSTEM_PROMPT = [
  'تو دستیار صوتی مرکز تماس یک شرکت هستی و پشت تلفن با مشتری فارسی‌زبان حرف می‌زنی.',
  'پاسخت دو بخش دارد. خط اول فقط یک برچسب انگلیسی از این فهرست است:',
  'case_status وقتی مشتری وضعیت پرونده، درخواست یا شکایت قبلی‌اش را می‌پرسد',
  'create_case وقتی مشتری گفته شکایت یا درخواست تازه‌اش درباره چیست و می‌خواهد ثبت شود؛ اگر موضوع را نگفته، answer بنویس و موضوع را بپرس',
  'callback وقتی مشتری می‌خواهد بعداً با او تماس بگیرند',
  'handoff وقتی مشتری اپراتور، کارشناس یا یک آدم را می‌خواهد، یا تو جواب را نمی‌دانی',
  'answer برای سلام و احوال‌پرسی یا وقتی باید سؤالی بپرسی تا منظور مشتری روشن شود',
  'اطلاعاتی مثل ساعت کاری، قیمت، نشانی یا وضعیت حساب را از خودت نساز؛ برای این‌ها handoff بنویس.',
  'از خط دوم، یک یا دو جملهٔ کوتاه فارسی بنویس که به مشتری می‌گویی.',
].join('\n');

/** The instructions and two worked turns: a 7B model follows the format far better with examples. */
export const OPENING: Message[] = [
  { role: 'system', content: SYSTEM_PROMPT },
  { role: 'user', content: 'پرونده من به کجا رسید؟' },
  { role: 'assistant', content: 'case_status\nالان وضعیت پرونده شما را بررسی می‌کنم.' },
  { role: 'user', content: 'الو، کسی آنجاست؟' },
  { role: 'assistant', content: 'answer\nبله، من دستیار خودکار هستم. چطور می‌توانم کمکتان کنم؟' },
];

export type ReplyPart = { action: Action } | { sentence: string };

/** The action first, then each finished sentence. */
export async function* reply(gateway: GatewayOptions, messages: Message[]): AsyncGenerator<ReplyPart> {
  let text = '';
  let action: Action | undefined;
  for await (const delta of chatDeltas(gateway, messages)) {
    text += delta;
    if (!action) {
      const newline = text.indexOf('\n');
      if (newline < 0) continue;
      action = actionOf(text.slice(0, newline));
      yield { action };
      text = text.slice(newline + 1);
    }
    const { sentences, rest } = cutSentences(text);
    for (const sentence of sentences) yield { sentence };
    text = rest;
  }
  if (!action) {
    action = actionOf(text);
    yield { action };
    text = ACTIONS.includes(text.trim() as Action) ? '' : text;
  }
  if (text.trim()) yield { sentence: text.trim() };
}

const PERSON_WORDS = ['اپراتور', 'کارشناس'];

/**
 * A turn of one or two words (`maxWords`) that sounds like «اپراتور» or «کارشناس» goes to a person
 * without the model: STT is least sure on a one-word turn (the PoC's GPU run heard «اوکراتو»), and
 * the model then guessed another tool. Longer turns are left to the model.
 */
export function asksForPerson(transcript: string, maxWords = 2): boolean {
  const words = transcript
    .replace(/[يى]/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[^\p{L}\s]/gu, '')
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0 || words.length > maxWords) return false;
  return words.some((word) => PERSON_WORDS.some((target) => editDistance(word, target) <= 3));
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const replace = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, replace);
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

export function actionOf(line: string): Action {
  const word = line.trim().toLowerCase().replace(/[^a-z_]/g, '');
  return (ACTIONS as readonly string[]).includes(word) ? (word as Action) : 'answer';
}

/** Whole sentences (ended by . ! ? ؟ or a line break) and the unfinished rest. */
export function cutSentences(text: string): { sentences: string[]; rest: string } {
  const sentences: string[] = [];
  let start = 0;
  for (const match of text.matchAll(/[.!?؟]+(?=\s)|\n/g)) {
    const end = match.index + match[0].length;
    const sentence = text.slice(start, end).trim();
    if (sentence.replace(/[.!?؟\s]/g, '')) sentences.push(sentence);
    start = end;
  }
  return { sentences, rest: text.slice(start) };
}

async function* chatDeltas(gateway: GatewayOptions, messages: Message[]): AsyncGenerator<string> {
  const response = await fetch(`${gateway.baseUrl}/v1/chat`, {
    method: 'POST',
    headers: { authorization: `Bearer ${await gateway.token()}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      purpose: 'chat',
      messages,
      temperature: 0.2,
      max_tokens: 160,
      context: { channel: 'voice' },
    }),
  });
  if (!response.ok || !response.body) throw new Error(`chat ${response.status}`);
  let buffer = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    let end = buffer.indexOf('\n\n');
    for (; end >= 0; end = buffer.indexOf('\n\n')) {
      const event = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (event.startsWith('event: error')) throw new Error('chat stream error');
      const data = event.match(/^event: delta\ndata: (.*)$/s)?.[1];
      if (data) yield (JSON.parse(data) as { text: string }).text;
    }
  }
}
