// P0 reference processes (PRD §10.3, T-118) in the designer's model, so the Lavin designer opens and
// edits them; `workflows/bpmns` holds their exported XML. Service tasks are external-worker topics
// that apps/worker handles through the Core API (ADR-002 §7). Book-meeting (Jitsi, T-124) and
// quote documents (T-110) are human steps until those tasks land.
import type { Design, DesignEdge, DesignNode } from './design.ts';

type Step = Omit<DesignNode, 'x' | 'y'>;

/** Lays steps out left to right; side branches (timers, alternative ends) go one row lower. */
function layout(steps: Step[], below: string[] = []): DesignNode[] {
  let column = 0;
  return steps.map((step) => {
    const lower = below.includes(step.id);
    const node = { ...step, x: 40 + column * 150, y: lower ? 240 : 100 };
    if (!lower) column++;
    return node;
  });
}

const flow = (source: string, target: string, extra: Partial<DesignEdge> = {}): DesignEdge => ({
  id: `f_${source}_${target}`,
  source,
  target,
  ...extra,
});

/** BPM-LEAD-01: routing → assignment → follow-up (escalated after a day) → qualified or not. */
export const leadToMeeting: Design = {
  key: 'BPM-LEAD-01',
  name: 'سرنخ تا جلسه',
  nodes: layout(
    [
      { id: 'created', kind: 'start', name: 'ثبت سرنخ' },
      { id: 'route', kind: 'businessRuleTask', name: 'مسیریابی', decisionKey: 'lead-routing' },
      { id: 'assign', kind: 'serviceTask', name: 'تخصیص به کارشناس', topic: 'lead.assign' },
      { id: 'follow_up', kind: 'userTask', name: 'پیگیری سرنخ', candidateGroups: ['lavin-sales'] },
      {
        id: 'follow_up_sla',
        kind: 'timerBoundary',
        name: 'مهلت پیگیری',
        attachedTo: 'follow_up',
        duration: 'P1D',
        cancelActivity: false,
      },
      {
        id: 'escalate',
        kind: 'userTask',
        name: 'پیگیری مدیر فروش',
        candidateGroups: ['lavin-sales-managers'],
      },
      { id: 'escalated', kind: 'end', name: 'ارجاع شد' },
      { id: 'record_status', kind: 'serviceTask', name: 'ثبت نتیجه', topic: 'lead.status' },
      { id: 'decision', kind: 'exclusiveGateway', name: 'واجد شرایط؟' },
      { id: 'qualified', kind: 'end', name: 'واجد شرایط' },
      { id: 'disqualified', kind: 'end', name: 'رد شد' },
    ],
    ['follow_up_sla', 'escalate', 'escalated', 'disqualified'],
  ),
  edges: [
    flow('created', 'route'),
    flow('route', 'assign'),
    flow('assign', 'follow_up'),
    flow('follow_up', 'record_status'),
    flow('record_status', 'decision'),
    flow('decision', 'qualified', { name: 'بله', condition: '${qualified}' }),
    flow('decision', 'disqualified', { name: 'خیر', isDefault: true }),
    flow('follow_up_sla', 'escalate'),
    flow('escalate', 'escalated'),
  ],
};

/** BPM-QUOTE-01: draft → discount policy (DMN) → manager approval if needed → dispatch → answer. */
export const quoteApproval: Design = {
  key: 'BPM-QUOTE-01',
  name: 'پیشنهاد تجاری',
  nodes: layout(
    [
      { id: 'requested', kind: 'start', name: 'درخواست پیشنهاد' },
      { id: 'draft', kind: 'userTask', name: 'تهیه پیش‌نویس', candidateGroups: ['lavin-sales'] },
      {
        id: 'price_policy',
        kind: 'businessRuleTask',
        name: 'سیاست تخفیف',
        decisionKey: 'discount-approval',
      },
      { id: 'needs_approval', kind: 'exclusiveGateway', name: 'نیاز به تأیید؟' },
      {
        id: 'manager_approval',
        kind: 'userTask',
        name: 'تأیید مدیر',
        candidateGroups: ['lavin-sales-managers'],
      },
      { id: 'approval', kind: 'exclusiveGateway', name: 'تأیید شد؟' },
      {
        id: 'dispatch',
        kind: 'userTask',
        name: 'ارسال برای مشتری',
        candidateGroups: ['lavin-sales'],
      },
      {
        id: 'customer_answer',
        kind: 'userTask',
        name: 'ثبت پاسخ مشتری',
        candidateGroups: ['lavin-sales'],
      },
      { id: 'answer', kind: 'exclusiveGateway', name: 'پذیرفت؟' },
      { id: 'accepted', kind: 'end', name: 'پذیرفته شد' },
      { id: 'rejected', kind: 'end', name: 'تأیید نشد' },
      { id: 'declined', kind: 'end', name: 'مشتری نپذیرفت' },
    ],
    ['rejected', 'declined'],
  ),
  edges: [
    flow('requested', 'draft'),
    flow('draft', 'price_policy'),
    flow('price_policy', 'needs_approval'),
    flow('needs_approval', 'dispatch', { name: 'بدون تأیید', condition: "${approver == 'none'}" }),
    flow('needs_approval', 'manager_approval', { isDefault: true }),
    flow('manager_approval', 'approval'),
    flow('approval', 'dispatch', { name: 'بله', condition: '${approved}' }),
    flow('approval', 'rejected', { name: 'خیر', isDefault: true }),
    flow('dispatch', 'customer_answer'),
    flow('customer_answer', 'answer'),
    flow('answer', 'accepted', { name: 'بله', condition: '${accepted}' }),
    flow('answer', 'declined', { name: 'خیر', isDefault: true }),
  ],
};

/** BPM-AI-CHANGE-01: golden-set eval → AI owner approval → staged release → monitor → rollback. */
export const aiChangeRelease: Design = {
  key: 'BPM-AI-CHANGE-01',
  name: 'انتشار تغییر Prompt/Model',
  nodes: layout(
    [
      { id: 'proposed', kind: 'start', name: 'پیشنهاد تغییر' },
      {
        id: 'evaluate',
        kind: 'userTask',
        name: 'ارزیابی golden set',
        candidateGroups: ['lavin-ai-admins'],
      },
      { id: 'eval_gate', kind: 'exclusiveGateway', name: 'ارزیابی موفق؟' },
      {
        id: 'owner_approval',
        kind: 'userTask',
        name: 'تأیید مالک AI',
        candidateGroups: ['lavin-ai-owners'],
      },
      { id: 'approval', kind: 'exclusiveGateway', name: 'تأیید شد؟' },
      {
        id: 'staged_release',
        kind: 'userTask',
        name: 'انتشار مرحله‌ای',
        candidateGroups: ['lavin-ai-admins'],
      },
      {
        id: 'monitor',
        kind: 'userTask',
        name: 'پایش پس از انتشار',
        candidateGroups: ['lavin-ai-admins'],
      },
      { id: 'breach', kind: 'exclusiveGateway', name: 'نقض آستانه؟' },
      { id: 'released', kind: 'end', name: 'منتشر شد' },
      { id: 'rollback', kind: 'userTask', name: 'بازگردانی', candidateGroups: ['lavin-ai-admins'] },
      { id: 'rolled_back', kind: 'end', name: 'بازگردانده شد' },
      { id: 'rejected', kind: 'end', name: 'رد شد' },
    ],
    ['rollback', 'rolled_back', 'rejected'],
  ),
  edges: [
    flow('proposed', 'evaluate'),
    flow('evaluate', 'eval_gate'),
    flow('eval_gate', 'owner_approval', { name: 'بله', condition: '${eval_passed}' }),
    flow('eval_gate', 'rejected', { name: 'خیر', isDefault: true }),
    flow('owner_approval', 'approval'),
    flow('approval', 'staged_release', { name: 'بله', condition: '${approved}' }),
    flow('approval', 'rejected', { name: 'خیر', isDefault: true }),
    flow('staged_release', 'monitor'),
    flow('monitor', 'breach'),
    flow('breach', 'rollback', { name: 'بله', condition: '${breach}' }),
    flow('breach', 'released', { name: 'خیر', isDefault: true }),
    flow('rollback', 'rolled_back'),
  ],
};

export const P0_PROCESSES = [leadToMeeting, quoteApproval, aiChangeRelease];
