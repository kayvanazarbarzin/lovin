// BPM-AI-CHANGE-01 (PRD §10.3, E2E-04, ADR-004 §6, T-407): a candidate prompt version is released
// only through the EVAL gate and a staged rollout. `ai.release.evaluate` waits for the release's
// golden-set run and applies the regression gate; an AI owner other than the author approves (or
// rejects, with a reason); `ai.release.stage` moves to the next share (the last stage, 100 %,
// activates the version) and sets `monitorUntil`; the monitoring card waits for that instant, or
// a person checks now or rolls back (with a reason); `ai.release.check` reads the stage's guardrail
// and refusal rates and answers `next` = stage | monitor (too few answers, watch longer) | release |
// rollback; `ai.release.rollback` returns to the version that was active before. Card outcomes
// carry the human decisions; the ai module's hook guards who may decide.
import type { Design } from './design.ts';

const outcomeIs = (value: string) => `\${outcome == '${value}'}`;
const nextIs = (value: string) => `\${next == '${value}'}`;
const ADMINS = ['lavin-ai-admins'];

const NODES: Design['nodes'] = [
  { id: 'proposed', kind: 'start', name: 'پیشنهاد تغییر', x: 40, y: 122 },
  {
    id: 'evaluate',
    kind: 'serviceTask',
    name: 'ارزیابی golden set و گیت',
    x: 120,
    y: 100,
    topic: 'ai.release.evaluate',
  },
  { id: 'evaluated', kind: 'exclusiveGateway', name: 'گیت موفق؟', x: 270, y: 115 },
  {
    id: 'approve',
    kind: 'userTask',
    name: 'تأیید مالک AI',
    x: 350,
    y: 100,
    candidateGroups: ADMINS,
  },
  { id: 'decision', kind: 'exclusiveGateway', name: 'تصمیم', x: 500, y: 115 },
  {
    id: 'stage',
    kind: 'serviceTask',
    name: 'انتشار مرحلهٔ بعد',
    x: 580,
    y: 100,
    topic: 'ai.release.stage',
  },
  {
    id: 'monitor',
    kind: 'userTask',
    name: 'پایش انتشار',
    x: 730,
    y: 100,
    candidateGroups: ADMINS,
  },
  {
    id: 'monitor_due',
    kind: 'timerBoundary',
    name: 'پایان پنجرهٔ پایش',
    x: 772,
    y: 162,
    attachedTo: 'monitor',
    dueDate: '${monitorUntil}',
  },
  { id: 'monitored', kind: 'exclusiveGateway', name: 'بررسی یا بازگردانی', x: 880, y: 115 },
  {
    id: 'check',
    kind: 'serviceTask',
    name: 'بررسی نرخ گاردریل',
    x: 960,
    y: 100,
    topic: 'ai.release.check',
  },
  { id: 'checked', kind: 'exclusiveGateway', name: 'گام بعد', x: 1110, y: 115 },
  { id: 'released', kind: 'end', name: 'منتشر شد', x: 1190, y: 122 },
  {
    id: 'rollback',
    kind: 'serviceTask',
    name: 'بازگردانی به نسخهٔ قبلی',
    x: 1110,
    y: 240,
    topic: 'ai.release.rollback',
  },
  { id: 'rolled_back', kind: 'end', name: 'بازگردانده شد', x: 1260, y: 262 },
  { id: 'failed', kind: 'end', name: 'رد در ارزیابی', x: 270, y: 262 },
  { id: 'rejected', kind: 'end', name: 'رد شد', x: 500, y: 262 },
];

const EDGES: Design['edges'] = [
  { id: 'f_proposed_evaluate', source: 'proposed', target: 'evaluate' },
  { id: 'f_evaluate_evaluated', source: 'evaluate', target: 'evaluated' },
  { id: 'f_eval_passed', source: 'evaluated', target: 'approve', condition: '${eval_passed}' },
  { id: 'f_eval_failed', source: 'evaluated', target: 'failed', isDefault: true },
  { id: 'f_approve_decision', source: 'approve', target: 'decision' },
  { id: 'f_approved', source: 'decision', target: 'stage', condition: outcomeIs('approved') },
  { id: 'f_rejected', source: 'decision', target: 'rejected', condition: outcomeIs('rejected') },
  { id: 'f_stage_monitor', source: 'stage', target: 'monitor' },
  { id: 'f_monitor_due', source: 'monitor_due', target: 'check' },
  { id: 'f_monitor_monitored', source: 'monitor', target: 'monitored' },
  { id: 'f_check_now', source: 'monitored', target: 'check', condition: outcomeIs('checked') },
  {
    id: 'f_manual_rollback',
    source: 'monitored',
    target: 'rollback',
    condition: outcomeIs('rolled_back'),
  },
  { id: 'f_check_checked', source: 'check', target: 'checked' },
  { id: 'f_next_stage', source: 'checked', target: 'stage', condition: nextIs('stage') },
  { id: 'f_watch_longer', source: 'checked', target: 'monitor', condition: nextIs('monitor') },
  { id: 'f_release', source: 'checked', target: 'released', condition: nextIs('release') },
  { id: 'f_breach', source: 'checked', target: 'rollback', condition: nextIs('rollback') },
  { id: 'f_rollback_end', source: 'rollback', target: 'rolled_back' },
];

export const aiChangeRelease: Design = {
  key: 'BPM-AI-CHANGE-01',
  name: 'انتشار تغییر Prompt/Model',
  nodes: NODES,
  edges: EDGES,
};
