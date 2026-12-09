import type { Design } from './design.ts';

/** PoC process (T-021): review a complaint; escalate after 4 h; approve or reject. */
export const complaintReview: Design = {
  key: 'lavin_complaint_review',
  name: 'بررسی شکایت',
  nodes: [
    { id: 'start', kind: 'start', name: 'ثبت شکایت', x: 40, y: 122 },
    {
      id: 'review',
      kind: 'userTask',
      name: 'بررسی کارشناس',
      x: 140,
      y: 100,
      candidateGroups: ['lavin-support'],
    },
    {
      id: 'sla',
      kind: 'timerBoundary',
      name: 'مهلت ۴ ساعته',
      x: 182,
      y: 162,
      attachedTo: 'review',
      duration: 'PT4H',
      cancelActivity: false,
    },
    {
      id: 'escalate',
      kind: 'userTask',
      name: 'ارجاع به سرپرست',
      x: 140,
      y: 240,
      candidateGroups: ['lavin-support-supervisors'],
    },
    { id: 'decide', kind: 'exclusiveGateway', name: 'نتیجه؟', x: 320, y: 115 },
    { id: 'resolved', kind: 'end', name: 'حل شد', x: 440, y: 60 },
    { id: 'rejected', kind: 'end', name: 'رد شد', x: 440, y: 180 },
    { id: 'escalated', kind: 'end', name: 'پایان ارجاع', x: 320, y: 262 },
  ],
  edges: [
    { id: 'f_start_review', source: 'start', target: 'review' },
    { id: 'f_review_decide', source: 'review', target: 'decide' },
    {
      id: 'f_resolved',
      source: 'decide',
      target: 'resolved',
      name: 'تأیید',
      condition: '${approved}',
    },
    { id: 'f_rejected', source: 'decide', target: 'rejected', name: 'رد', isDefault: true },
    { id: 'f_sla_escalate', source: 'sla', target: 'escalate' },
    { id: 'f_escalate_end', source: 'escalate', target: 'escalated' },
  ],
};

const COMPLAINT_NODES: Design['nodes'] = [
  { id: 'received', kind: 'start', name: 'ثبت شکایت', x: 40, y: 122 },
  {
    id: 'severity',
    kind: 'businessRuleTask',
    name: 'تعیین مهلت',
    x: 100,
    y: 100,
    decisionKey: 'complaint-severity',
  },
  // The decision's `slaDuration` counts working time: the worker turns it into the due instant.
  { id: 'due', kind: 'serviceTask', name: 'محاسبه سررسید', x: 100, y: 180, topic: 'sla.due' },
  {
    id: 'handle',
    kind: 'userTask',
    name: 'رسیدگی به شکایت',
    x: 140,
    y: 100,
    candidateGroups: ['lavin-support'],
  },
  {
    id: 'sla',
    kind: 'timerBoundary',
    name: 'مهلت پاسخ',
    x: 182,
    y: 162,
    attachedTo: 'handle',
    dueDate: '${slaDueAt}',
    cancelActivity: false,
  },
  {
    id: 'supervise',
    kind: 'userTask',
    name: 'بررسی سرپرست',
    x: 140,
    y: 240,
    candidateGroups: ['lavin-support-supervisors'],
  },
  { id: 'outcome', kind: 'exclusiveGateway', name: 'نتیجه', x: 320, y: 115 },
  {
    id: 'confirm',
    kind: 'userTask',
    name: 'تأیید مشتری',
    x: 440,
    y: 40,
    candidateGroups: ['lavin-support'],
  },
  { id: 'confirmation', kind: 'exclusiveGateway', name: 'مشتری تأیید کرد؟', x: 590, y: 55 },
  { id: 'closed', kind: 'end', name: 'بسته شد', x: 700, y: 62 },
  { id: 'rejected', kind: 'end', name: 'رد شد', x: 440, y: 180 },
  { id: 'supervised', kind: 'end', name: 'پایان بررسی', x: 320, y: 262 },
];

const COMPLAINT_EDGES: Design['edges'] = [
  { id: 'f_received_severity', source: 'received', target: 'severity' },
  { id: 'f_severity_due', source: 'severity', target: 'due' },
  { id: 'f_due_handle', source: 'due', target: 'handle' },
  { id: 'f_handle_outcome', source: 'handle', target: 'outcome' },
  {
    id: 'f_resolved',
    source: 'outcome',
    target: 'confirm',
    condition: "${outcome == 'resolved'}",
  },
  { id: 'f_confirm_confirmation', source: 'confirm', target: 'confirmation' },
  { id: 'f_closed', source: 'confirmation', target: 'closed', condition: '${confirmed}' },
  // Not confirmed by the customer: the case goes back to the agent (reopened).
  { id: 'f_reopened', source: 'confirmation', target: 'handle', isDefault: true },
  {
    id: 'f_rejected',
    source: 'outcome',
    target: 'rejected',
    condition: "${outcome == 'rejected'}",
  },
  { id: 'f_sla_supervise', source: 'sla', target: 'supervise' },
  { id: 'f_supervise_end', source: 'supervise', target: 'supervised' },
];

/**
 * BPM-COMPLAINT-01 (E2E-02): the `complaint-severity` decision sets `slaDuration` from the case's
 * `severity`, the `sla.due` service task turns it into `slaDueAt` on the working calendar (T-121);
 * the agent handles the case and the SLA timer escalates to a supervisor at that instant.
 */
export const supportComplaint: Design = {
  key: 'BPM-COMPLAINT-01',
  name: 'رسیدگی به شکایت',
  nodes: COMPLAINT_NODES,
  edges: COMPLAINT_EDGES,
};

const CONTENT_NODES: Design['nodes'] = [
  { id: 'submitted', kind: 'start', name: 'ارسال برای بازبینی', x: 40, y: 122 },
  {
    id: 'review',
    kind: 'userTask',
    name: 'بازبینی محتوا',
    x: 120,
    y: 100,
    candidateGroups: ['lavin-content'],
  },
  { id: 'reviewed', kind: 'exclusiveGateway', name: 'نتیجه بازبینی', x: 270, y: 115 },
  {
    id: 'approve',
    kind: 'userTask',
    name: 'تأیید برند و حقوقی',
    x: 350,
    y: 100,
    candidateGroups: ['lavin-brand'],
  },
  { id: 'decision', kind: 'exclusiveGateway', name: 'تصمیم', x: 500, y: 115 },
  {
    id: 'schedule',
    kind: 'userTask',
    name: 'زمان‌بندی انتشار',
    x: 580,
    y: 100,
    candidateGroups: ['lavin-content'],
  },
  { id: 'timed', kind: 'exclusiveGateway', name: 'زمان‌بندی شد؟', x: 730, y: 115 },
  {
    id: 'publish',
    kind: 'userTask',
    name: 'انتشار',
    x: 810,
    y: 100,
    candidateGroups: ['lavin-content'],
  },
  { id: 'channel', kind: 'exclusiveGateway', name: 'روش انتشار', x: 960, y: 115 },
  { id: 'published', kind: 'end', name: 'منتشر شد', x: 1060, y: 62 },
  { id: 'exported', kind: 'end', name: 'خروجی دستی', x: 1060, y: 182 },
  { id: 'withdrawn', kind: 'end', name: 'کنار گذاشته شد', x: 60, y: 262 },
  // The rework task goes to the draft's writer (variable set when the process starts).
  {
    id: 'revise',
    kind: 'userTask',
    name: 'اصلاح محتوا',
    x: 350,
    y: 240,
    assignee: '${lavinWriterId}',
    candidateGroups: ['lavin-content'],
  },
  { id: 'resubmit', kind: 'exclusiveGateway', name: 'ارسال دوباره؟', x: 200, y: 255 },
];

const outcomeIs = (value: string) => `\${outcome == '${value}'}`;

// Every user task leaves through a gateway with at least two branches (Flowable refuses a condition
// on a single one), so a card dropped on a column whose outcome the step does not allow is refused
// by the engine (AT-06).
const CONTENT_EDGES: Design['edges'] = [
  { id: 'f_submitted_review', source: 'submitted', target: 'review' },
  { id: 'f_review_reviewed', source: 'review', target: 'reviewed' },
  { id: 'f_reviewed', source: 'reviewed', target: 'approve', condition: outcomeIs('reviewed') },
  {
    id: 'f_review_changes',
    source: 'reviewed',
    target: 'revise',
    condition: outcomeIs('changes_requested'),
  },
  { id: 'f_approve_decision', source: 'approve', target: 'decision' },
  { id: 'f_approved', source: 'decision', target: 'schedule', condition: outcomeIs('approved') },
  {
    id: 'f_approve_changes',
    source: 'decision',
    target: 'revise',
    condition: outcomeIs('changes_requested'),
  },
  { id: 'f_schedule_timed', source: 'schedule', target: 'timed' },
  { id: 'f_scheduled', source: 'timed', target: 'publish', condition: outcomeIs('scheduled') },
  {
    id: 'f_schedule_changes',
    source: 'timed',
    target: 'revise',
    condition: outcomeIs('changes_requested'),
  },
  { id: 'f_publish_channel', source: 'publish', target: 'channel' },
  { id: 'f_published', source: 'channel', target: 'published', condition: outcomeIs('published') },
  { id: 'f_exported', source: 'channel', target: 'exported', condition: outcomeIs('exported') },
  // A calendar move (T-323): a new time outside the freeze window waits again for publication; a
  // move into the window, or of a publication already inside it, goes back to approval.
  {
    id: 'f_rescheduled',
    source: 'channel',
    target: 'publish',
    condition: outcomeIs('rescheduled'),
  },
  { id: 'f_reapproval', source: 'channel', target: 'approve', condition: outcomeIs('reapproval') },
  { id: 'f_revise_resubmit', source: 'revise', target: 'resubmit' },
  // The reworked version goes back to review; the writer may also withdraw the draft.
  {
    id: 'f_resubmitted',
    source: 'resubmit',
    target: 'review',
    condition: outcomeIs('resubmitted'),
  },
  { id: 'f_withdrawn', source: 'resubmit', target: 'withdrawn', condition: outcomeIs('withdrawn') },
];

/**
 * BPM-CONTENT-01 (MKT-005, AT-06, AT-16): review → brand/legal approval → schedule → publish or
 * manual export. Review, approval or scheduling may send the draft back to its writer for rework,
 * which returns to review or is withdrawn. A scheduled publication may be moved (T-323): to the
 * publish step again, or back to approval when the freeze window applies. Card columns carry the
 * outcomes; the content module guards who may decide.
 */
export const contentApproval: Design = {
  key: 'BPM-CONTENT-01',
  name: 'تأیید محتوا',
  nodes: CONTENT_NODES,
  edges: CONTENT_EDGES,
};
