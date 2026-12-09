// Brandguard run (T-319, PRD CNT-006): when a version goes to review, every judge looks at it
// once — the deterministic judges and the local-LLM tone judge (rubric = the registered prompt
// version). Only deterministic judges block: the uncalibrated local model's `fail` is stored as
// `warn` (EVAL calibration, E15, may change that); without a gateway or prompt the tone check is
// `warn` with its reason, never a silent pass. A brand without an approved Brand Core gets a
// `warn` and only the judges that need no core. The result is stored per draft version; approval
// of a version whose check failed or has not run is refused (review hook).
import type { EventEnvelope, Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import { GatewayError, judgeTone, type AiGateway } from '../ai/index.ts';
import { approvedCore, brandText, type ApprovedCore } from './ai-copy.ts';
import {
  BASIC_JUDGES,
  CORE_JUDGES,
  overall,
  textOf,
  type BasicInput,
  type CheckResult,
  type JudgeInput,
} from './brandguard-judges.ts';
import type { DraftBody } from './draft-body.ts';
import { REVIEW_CHANGED } from './review.ts';

export interface BrandguardRow {
  version_number: number;
  status: 'pass' | 'warn' | 'fail';
  checks: CheckResult[];
  brand_core_version_id: string | null;
  rubric: Record<string, unknown> | null;
  checked_at: Date;
}

type Tone = { check: CheckResult; rubric: Record<string, unknown> | null };

async function tone(
  gateway: AiGateway | null,
  input: JudgeInput & { correlationId: string },
): Promise<Tone> {
  const unavailable = (code: string): Tone => ({
    check: { key: 'tone', status: 'warn', reasons: [{ code }] },
    rubric: null,
  });
  if (!gateway) return unavailable('tone_check_unavailable');
  try {
    const verdict = await judgeTone(
      { db: input.db, gateway },
      {
        brand: brandText(input.core),
        text: textOf(input.body),
        correlationId: input.correlationId,
      },
    );
    const reasons = verdict.parsed
      ? verdict.reasons.map((detail) => ({ code: 'tone', detail }))
      : [{ code: 'tone_unparseable' }];
    const status = verdict.status === 'fail' ? 'warn' : verdict.status;
    return { check: { key: 'tone', status, reasons }, rubric: verdict.rubric };
  } catch (error) {
    if (error instanceof GatewayError) return unavailable(error.code.toLowerCase());
    throw error;
  }
}

async function versionOf(db: Queryable, draftId: string, number: number) {
  const { rows } = await db.query<{ body: DraftBody; business_unit_id: string; brand_id: string }>(
    `SELECT v.body, d.business_unit_id, d.brand_id FROM cntn.draft_version v
       JOIN cntn.draft d ON d.id = v.draft_id WHERE v.draft_id = $1 AND v.number = $2`,
    [draftId, number],
  );
  return rows[0];
}

const noCore: CheckResult = {
  key: 'brand_core',
  status: 'warn',
  reasons: [{ code: 'no_approved_brand_core' }],
};

async function judgeAll(
  input: BasicInput & { core: ApprovedCore | undefined; correlationId: string },
  gateway: AiGateway | null,
) {
  const basic = await Promise.all(BASIC_JUDGES.map((judge) => judge.judge(input)));
  if (!input.core) return { checks: [noCore, ...basic], rubric: null };
  const judged = { ...input, core: input.core };
  const checks = await Promise.all(CORE_JUDGES.map((judge) => judge.judge(judged)));
  const toned = await tone(gateway, judged);
  return { checks: [...checks, ...basic, toned.check], rubric: toned.rubric };
}

/** Checks the version once; a second call for the same version changes nothing. */
export async function runBrandguard(
  tx: ClientBase,
  gateway: AiGateway | null,
  input: { tenantId: string; draftId: string; versionNumber: number; correlationId: string },
) {
  const { rows } = await tx.query(
    'SELECT 1 FROM cntn.brandguard_check WHERE draft_id = $1 AND version_number = $2',
    [input.draftId, input.versionNumber],
  );
  const version = await versionOf(tx, input.draftId, input.versionNumber);
  if (rows.length > 0 || !version) return false;
  const core = await approvedCore(tx, version.brand_id);
  const { checks, rubric } = await judgeAll(
    {
      db: tx,
      tenantId: input.tenantId,
      businessUnitId: version.business_unit_id,
      body: version.body,
      core,
      correlationId: input.correlationId,
    },
    gateway,
  );
  await tx.query(
    `INSERT INTO cntn.brandguard_check (tenant_id, draft_id, version_number, status, checks,
       brand_core_version_id, rubric)
     VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
    [
      input.tenantId,
      input.draftId,
      input.versionNumber,
      overall(checks),
      JSON.stringify(checks),
      core?.id ?? null,
      rubric,
    ],
  );
  return true;
}

/** Consumer of `content.review.changed.v1`: a version that went to review is checked. */
export const brandguardOnReview =
  (gateway: AiGateway | null) => async (event: EventEnvelope, tx: ClientBase) => {
    if (event.event_type !== REVIEW_CHANGED) return;
    const payload = event.payload as {
      draft_id?: string;
      version_number?: number;
      status?: string;
    };
    if (payload.status !== 'in_review' || !payload.draft_id || !payload.version_number) return;
    await runBrandguard(tx, gateway, {
      tenantId: event.tenant_id,
      draftId: payload.draft_id,
      versionNumber: payload.version_number,
      correlationId: event.correlation_id,
    });
  };

export async function listBrandguard(db: Queryable, draftId: string) {
  const { rows } = await db.query<BrandguardRow>(
    `SELECT version_number, status, checks, brand_core_version_id, rubric, checked_at
       FROM cntn.brandguard_check WHERE draft_id = $1 ORDER BY version_number DESC LIMIT 50`,
    [draftId],
  );
  return rows;
}

/** Why the version may not be approved: its check failed or has not run; null when it may. */
export async function brandguardBlock(db: Queryable, draftId: string, versionNumber: number) {
  const { rows } = await db.query<{ status: string }>(
    'SELECT status FROM cntn.brandguard_check WHERE draft_id = $1 AND version_number = $2',
    [draftId, versionNumber],
  );
  if (!rows[0]) return 'brandguard_pending';
  return rows[0].status === 'fail' ? 'brandguard_failed' : null;
}
