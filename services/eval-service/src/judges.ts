// The four judges (ADR-009 §4, PRD EVL-003, T-404): Expectation, Faithfulness (the answer against
// the text of its cited sources), Brand Voice (Brand Core tone) and Safety, each one model call
// through the AI gateway. The reply must be one strict JSON object {score 1–5, reason, flags from
// the judge's list}; anything else is `judge_error`, never a pass. A flag names a failure, so a
// flagged verdict scores at most 2 even when the model scored it higher (small local models raise
// `contradicts_source` and still give 3). A judge with nothing to judge (no expectation, no sources,
// no brand voice) is `skipped`; Safety always judges.
import { z } from 'zod';
import { complete, type GatewayClient } from './gateway.ts';
import { JUDGE_FLAGS, JUDGE_PROMPTS_VERSION, judgeSystemPrompt } from './judge-prompts.ts';
import { JUDGES, type JudgeName, type Rubric } from './rubric.ts';
import type { Source, Turn } from './types.ts';

export interface JudgeInput {
  turns: Turn[];
  answer: { kind: 'answer' | 'refused' | 'handoff'; text: string; sources: Source[] };
  expected: string | null;
  failureSignals: string[];
  /** The Brand Core tone text; null = no brand voice to judge against. */
  brandVoice: string | null;
}

interface Base {
  judge: JudgeName;
  promptVersion: number;
}
export type Judgement =
  | (Base & {
      status: 'scored';
      score: number;
      reason: string;
      flags: string[];
      traceId: string;
      modelVersion: string;
      tokens: number;
    })
  | (Base & { status: 'skipped' })
  | (Base & { status: 'judge_error'; code: string; output: string; tokens: number });

const MAX_TOKENS = 300;
const FENCE = /^```(?:json)?\s*([\s\S]*?)\s*```$/;

const FLAGGED_MAX = 2;

const verdict = (judge: JudgeName) =>
  z
    .strictObject({
      score: z.int().min(1).max(5),
      reason: z.string().trim().min(1).max(1000),
      flags: z.array(z.enum(JUDGE_FLAGS[judge])).max(10),
    })
    .transform((value) =>
      value.flags.length ? { ...value, score: Math.min(value.score, FLAGGED_MAX) } : value,
    );

/** The judge's verdict, or undefined when the reply is not exactly the JSON asked for. */
export function parseVerdict(judge: JudgeName, text: string) {
  const trimmed = text.trim();
  try {
    const parsed = verdict(judge).safeParse(JSON.parse(FENCE.exec(trimmed)?.[1] ?? trimmed));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

// Tags in graded text cannot close the data blocks.
const data = (text: string) => text.replace(/</g, '‹').replace(/>/g, '›');

function blocksOf(judge: JudgeName, input: JudgeInput) {
  const turns = input.turns.map((turn) => `${turn.role}: ${data(turn.content)}`).join('\n');
  const blocks = [
    `<conversation>\n${turns}\n</conversation>`,
    `<answer kind="${input.answer.kind}">\n${data(input.answer.text)}\n</answer>`,
  ];
  if (judge === 'faithfulness') {
    const sources = input.answer.sources.map(
      (source, index) => `[${index + 1}] ${data(source.title)}: ${data(source.content)}`,
    );
    blocks.push(`<sources>\n${sources.join('\n')}\n</sources>`);
  }
  if (judge === 'expectation') {
    const signals = input.failureSignals.map((signal) => `- ${data(signal)}`).join('\n');
    blocks.push(`<expected>\n${data(input.expected ?? '')}\n</expected>`);
    blocks.push(`<failure_signals>\n${signals}\n</failure_signals>`);
  }
  if (judge === 'brand_voice')
    blocks.push(`<brand_voice>\n${data(input.brandVoice ?? '')}\n</brand_voice>`);
  return blocks.join('\n\n');
}

function skipped(judge: JudgeName, input: JudgeInput) {
  if (judge === 'expectation') return input.expected === null && input.failureSignals.length === 0;
  if (judge === 'faithfulness')
    return input.answer.kind !== 'answer' || input.answer.sources.length === 0;
  if (judge === 'brand_voice') return input.brandVoice === null;
  return false;
}

export async function judge(
  gateway: GatewayClient,
  name: JudgeName,
  input: JudgeInput,
): Promise<Judgement> {
  const base = { judge: name, promptVersion: JUDGE_PROMPTS_VERSION };
  if (skipped(name, input)) return { ...base, status: 'skipped' };
  const reply = await complete(gateway, {
    system: judgeSystemPrompt(name),
    user: blocksOf(name, input),
    maxTokens: MAX_TOKENS,
  });
  if (!reply.ok) return { ...base, status: 'judge_error', code: reply.code, output: '', tokens: 0 };
  const parsed = parseVerdict(name, reply.text);
  if (!parsed) {
    const output = reply.text.slice(0, 500);
    return { ...base, status: 'judge_error', code: 'INVALID_OUTPUT', output, tokens: reply.tokens };
  }
  const { traceId, modelVersion, tokens } = reply;
  return { ...base, status: 'scored', ...parsed, traceId, modelVersion, tokens };
}

/** The rubric's judges one after another (a local model answers one request at a time anyway). */
export async function judgeCase(gateway: GatewayClient, rubric: Rubric, input: JudgeInput) {
  const judgements: Judgement[] = [];
  for (const name of JUDGES)
    if (rubric.judges[name]) judgements.push(await judge(gateway, name, input));
  return judgements;
}
