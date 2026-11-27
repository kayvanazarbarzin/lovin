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
