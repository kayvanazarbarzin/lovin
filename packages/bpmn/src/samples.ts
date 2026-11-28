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

/**
 * BPM-CONTENT-01 (AT-06): from "awaiting approval" only approve or request changes is possible;
 * a revision returns to approval.
 */
export const contentApproval: Design = {
  key: 'BPM-CONTENT-01',
  name: 'تأیید محتوا',
  nodes: [
    { id: 'submitted', kind: 'start', name: 'ارسال برای تأیید', x: 40, y: 122 },
    {
      id: 'approve',
      kind: 'userTask',
      name: 'تأیید محتوا',
      x: 140,
      y: 100,
      candidateGroups: ['lavin-brand'],
    },
    { id: 'decision', kind: 'exclusiveGateway', name: 'تصمیم', x: 320, y: 115 },
    {
      id: 'publish',
      kind: 'userTask',
      name: 'انتشار',
      x: 420,
      y: 40,
      candidateGroups: ['lavin-content'],
    },
    {
      id: 'revise',
      kind: 'userTask',
      name: 'اصلاح',
      x: 420,
      y: 180,
      candidateGroups: ['lavin-content'],
    },
    { id: 'published', kind: 'end', name: 'منتشر شد', x: 600, y: 62 },
  ],
  edges: [
    { id: 'f_submitted_approve', source: 'submitted', target: 'approve' },
    { id: 'f_approve_decision', source: 'approve', target: 'decision' },
    {
      id: 'f_approved',
      source: 'decision',
      target: 'publish',
      condition: "${outcome == 'approved'}",
    },
    {
      id: 'f_changes',
      source: 'decision',
      target: 'revise',
      condition: "${outcome == 'changes_requested'}",
    },
    { id: 'f_publish_end', source: 'publish', target: 'published' },
    // The revised content goes back for approval instead of ending the process.
    { id: 'f_revise_approve', source: 'revise', target: 'approve' },
  ],
};
