// Translation and rewrite of numbered lines through the AI gateway (T-518, CNT-011): transcript
// segments go to a registered prompt (`content.translate` / `content.rewrite`, created and
// activated by the tenant) as `N| text` lines, in batches, and must come back with exactly the
// same numbers. A batch that loses or adds a line is refused (502 AI_OUTPUT_INVALID), so no text
// ever moves to another segment's times. The caller stores the result as an unreviewed version.
import { normalizePersian } from '@lavin/i18n';
import { chatOnce, GatewayError, type AiGateway } from './gateway-chat.ts';

export const TEXT_PROMPTS = { translate: 'content.translate', rewrite: 'content.rewrite' } as const;
const LANGUAGE_NAMES = { fa: 'Persian', en: 'English', ar: 'Arabic', tr: 'Turkish' } as const;
const BATCH = 40;
const DIGITS = /[۰-۹٠-٩]/gu;
const latin = (digits: string) =>
  digits.replace(DIGITS, (digit) => String('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩'.indexOf(digit) % 10));

export interface LinesRequest {
  mode: keyof typeof TEXT_PROMPTS;
  /** The language of the answer: the target of a translation, Persian for a rewrite. */
  language: keyof typeof LANGUAGE_NAMES;
  lines: string[];
  correlationId: string;
}

/** The answer's lines in input order, or null when a number is missing, repeated or extra. */
export function parseNumbered(text: string, count: number): string[] | null {
  const found = new Map<number, string>();
  for (const line of text.split('\n')) {
    const match = /^\s*([0-9۰-۹٠-٩]{1,4})\s*[|:.)-]\s*(.*\S)\s*$/u.exec(line);
    if (!match) continue;
    const number = Number(latin(match[1] ?? ''));
    if (found.has(number)) return null;
    found.set(number, match[2] ?? '');
  }
  const lines = Array.from({ length: count }, (_, index) => found.get(index + 1));
  if (found.size !== count || lines.some((line) => line === undefined)) return null;
  return lines as string[];
}

const taskOf = (request: LinesRequest, count: number) =>
  [
    request.mode === 'translate'
      ? `Translate every numbered line into ${LANGUAGE_NAMES[request.language]}.`
      : 'Rewrite every numbered line in clear, fluent Persian with the same meaning.',
    `Answer with exactly ${count} lines in the form "N| text", one for each input line, and nothing else.`,
  ].join(' ');

export async function rewriteLines(gateway: AiGateway, request: LinesRequest) {
  const lines: string[] = [];
  const traceIds: string[] = [];
  let modelVersion = '';
  for (let start = 0; start < request.lines.length; start += BATCH) {
    const batch = request.lines.slice(start, start + BATCH);
    const numbered = batch.map((line, index) => `${index + 1}| ${line.replace(/\s+/gu, ' ')}`);
    const reply = await chatOnce(gateway, {
      promptKey: TEXT_PROMPTS[request.mode],
      messages: [
        { role: 'user', content: `${taskOf(request, batch.length)}\n\n${numbered.join('\n')}` },
      ],
      temperature: 0.2,
      // Persian takes many tokens per word; the prompt's own limit is for its usual short answers.
      maxTokens: 100 * batch.length + 50,
      correlationId: request.correlationId,
      trace: { retrieval_ids: [], citations: [], safety_flags: [] },
    });
    const answer = parseNumbered(reply.text, batch.length);
    if (!answer) throw new GatewayError(502, 'AI_OUTPUT_INVALID');
    lines.push(...(request.language === 'fa' ? answer.map(normalizePersian) : answer));
    traceIds.push(reply.traceId);
    modelVersion = reply.modelVersion;
  }
  return { lines, traceIds, modelVersion, promptKey: TEXT_PROMPTS[request.mode] };
}
