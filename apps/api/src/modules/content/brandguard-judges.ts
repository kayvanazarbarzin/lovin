// Brandguard judges (T-319, PRD CNT-006): each looks at one draft version against the brand's
// approved Brand Core and answers pass/warn/fail with reasons. The deterministic ones need only
// the text; the tone judge asks the local model (ai module). EVAL judges (E15) will plug in
// through the same `Judge` interface.
import { normalizePersian } from '@lavin/i18n';
import type { Queryable } from '@lavin/events';
import { uncitedClaims } from '../ai/index.ts';
import type { ApprovedCore } from './ai-copy.ts';
import { checkBodyAssets, type DraftBody } from './draft-body.ts';

export type GuardStatus = 'pass' | 'warn' | 'fail';
export interface Reason {
  code: string;
  detail?: string;
}
export interface CheckResult {
  key: string;
  status: GuardStatus;
  reasons: Reason[];
}
export interface JudgeInput {
  db: Queryable;
  tenantId: string;
  businessUnitId: string;
  body: DraftBody;
  core: ApprovedCore;
}
export type BasicInput = Omit<JudgeInput, 'core'>;
export interface Judge<Input extends BasicInput = JudgeInput> {
  key: string;
  judge(input: Input): Promise<CheckResult>;
}

const plain = (text: string) => normalizePersian(text).toLowerCase().replace(/‌/g, '');
export const textOf = (body: DraftBody) =>
  body.blocks
    .filter((block) => block.type !== 'image')
    .map((block) => block.text)
    .join('\n\n');

const result = (key: string, failing: GuardStatus, reasons: Reason[]): CheckResult => ({
  key,
  status: reasons.length ? failing : 'pass',
  reasons,
});

/** Phrases of the Brand Core list found in the text (`present`) or missing from it. */
function phrases(input: BasicInput, list: string[], present: boolean) {
  const text = plain(textOf(input.body));
  return list.filter((phrase) => text.includes(plain(phrase)) === present);
}

const listJudge = (
  key: string,
  pick: (core: ApprovedCore) => string[],
  rule: { present: boolean; status: GuardStatus; code: string },
): Judge => ({
  key,
  judge: async (input) =>
    result(
      key,
      rule.status,
      phrases(input, pick(input.core), rule.present).map((detail) => ({ code: rule.code, detail })),
    ),
});

const ctaJudge: Judge = {
  key: 'cta',
  judge: async (input) => {
    const ctas = input.core.sections.ctas;
    const used = ctas.length === 0 || phrases(input, ctas, true).length > 0;
    return result('cta', 'warn', used ? [] : [{ code: 'no_brand_cta' }]);
  },
};

const claimsJudge: Judge<BasicInput> = {
  key: 'claims',
  judge: async (input) =>
    result(
      'claims',
      'warn',
      uncitedClaims(textOf(input.body)).map((sentence) => ({
        code: 'uncited_claim',
        detail: sentence.slice(0, 200),
      })),
    ),
};

const assetsJudge: Judge<BasicInput> = {
  key: 'asset_rights',
  judge: async (input) => {
    const refused = await checkBodyAssets(input.db, {
      tenantId: input.tenantId,
      businessUnitId: input.businessUnitId,
      body: input.body,
      at: new Date(),
    });
    return result('asset_rights', 'fail', refused ? [{ code: refused.code.toLowerCase() }] : []);
  },
};

/** Judges that compare the text with the Brand Core (run only when the brand has one). */
export const CORE_JUDGES: Judge[] = [
  listJudge('forbidden_words', (core) => core.sections.words.forbidden, {
    present: true,
    status: 'fail',
    code: 'forbidden_word',
  }),
  listJudge('red_lines', (core) => core.sections.red_lines, {
    present: true,
    status: 'fail',
    code: 'red_line',
  }),
  listJudge('legal_text', (core) => core.sections.legal_requirements, {
    present: false,
    status: 'fail',
    code: 'legal_text_missing',
  }),
  ctaJudge,
];

/** Judges that need no Brand Core. */
export const BASIC_JUDGES: Judge<BasicInput>[] = [claimsJudge, assetsJudge];

const RANK: Record<GuardStatus, number> = { pass: 0, warn: 1, fail: 2 };
export const overall = (checks: CheckResult[]): GuardStatus =>
  checks.reduce<GuardStatus>(
    (worst, check) => (RANK[check.status] > RANK[worst] ? check.status : worst),
    'pass',
  );
