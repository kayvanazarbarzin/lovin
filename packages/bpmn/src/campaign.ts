// BPM-CAMPAIGN-01 (PRD MKT-005, T-325): a campaign is reviewed, then approved for brand and legal
// fit (or sent back for rework, or rejected) — both by holders of `marketing.campaign.approve`
// (marketing managers of the unit, brand approvers of the campaign's team) — then waits for its
// start time and runs until its end time.
// The two timers read the campaign period from process variables set at the start; the worker's
// `campaign.start`/`campaign.finish` topics move the campaign's stage. A person with publish rights
// may start it early, end it early or cancel it. Card columns carry the outcomes; the marketing
// module guards who may decide.
import type { Design } from './design.ts';

const outcomeIs = (value: string) => `\${outcome == '${value}'}`;

const NODES: Design['nodes'] = [
  { id: 'submitted', kind: 'start', name: 'ارسال برای تأیید', x: 40, y: 122 },
  {
    id: 'review',
    kind: 'userTask',
    name: 'بازبینی کمپین',
    x: 120,
    y: 100,
    candidateGroups: ['lavin-marketing'],
  },
  { id: 'reviewed', kind: 'exclusiveGateway', name: 'نتیجه بازبینی', x: 270, y: 115 },
  {
    id: 'approve',
    kind: 'userTask',
    name: 'تأیید برند و حقوقی کمپین',
    x: 350,
    y: 100,
    candidateGroups: ['lavin-brand', 'lavin-marketing'],
  },
  { id: 'decision', kind: 'exclusiveGateway', name: 'تصمیم', x: 500, y: 115 },
  {
    id: 'scheduled',
    kind: 'userTask',
    name: 'در انتظار شروع کمپین',
    x: 580,
    y: 100,
    candidateGroups: ['lavin-marketing'],
  },
  {
    id: 'start_due',
    kind: 'timerBoundary',
    name: 'زمان شروع',
    x: 622,
    y: 162,
    attachedTo: 'scheduled',
    dueDate: '${startsAt}',
  },
  { id: 'launch', kind: 'exclusiveGateway', name: 'شروع یا لغو', x: 730, y: 115 },
  { id: 'start', kind: 'serviceTask', name: 'شروع کمپین', x: 810, y: 100, topic: 'campaign.start' },
  {
    id: 'running',
    kind: 'userTask',
    name: 'کمپین در حال اجرا',
    x: 960,
    y: 100,
    candidateGroups: ['lavin-marketing'],
  },
  {
    id: 'end_due',
    kind: 'timerBoundary',
    name: 'زمان پایان',
    x: 1002,
    y: 162,
    attachedTo: 'running',
    dueDate: '${endsAt}',
  },
  { id: 'close', kind: 'exclusiveGateway', name: 'پایان یا لغو', x: 1110, y: 115 },
  {
    id: 'finish',
    kind: 'serviceTask',
    name: 'پایان کمپین',
    x: 1190,
    y: 100,
    topic: 'campaign.finish',
  },
  { id: 'done', kind: 'end', name: 'انجام شد', x: 1340, y: 122 },
  { id: 'cancelled', kind: 'end', name: 'لغو شد', x: 1110, y: 262 },
  { id: 'rejected', kind: 'end', name: 'رد شد', x: 500, y: 20 },
  // The rework task goes to the campaign's owner (variable set when the process starts).
  {
    id: 'revise',
    kind: 'userTask',
    name: 'اصلاح کمپین',
    x: 350,
    y: 240,
    assignee: '${lavinOwnerId}',
    candidateGroups: ['lavin-marketing'],
  },
  { id: 'resubmit', kind: 'exclusiveGateway', name: 'ارسال دوباره؟', x: 200, y: 255 },
  { id: 'withdrawn', kind: 'end', name: 'پس گرفته شد', x: 60, y: 262 },
];

// Every user task leaves through a gateway with at least two branches, so a card dropped on a
// column whose outcome the step does not allow is refused by the engine (AT-06).
const EDGES: Design['edges'] = [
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
  { id: 'f_approved', source: 'decision', target: 'scheduled', condition: outcomeIs('approved') },
  {
    id: 'f_approve_changes',
    source: 'decision',
    target: 'revise',
    condition: outcomeIs('changes_requested'),
  },
  { id: 'f_rejected', source: 'decision', target: 'rejected', condition: outcomeIs('rejected') },
  { id: 'f_scheduled_launch', source: 'scheduled', target: 'launch' },
  { id: 'f_started', source: 'launch', target: 'start', condition: outcomeIs('started') },
  {
    id: 'f_launch_cancelled',
    source: 'launch',
    target: 'cancelled',
    condition: outcomeIs('cancelled'),
  },
  { id: 'f_start_due', source: 'start_due', target: 'start' },
  { id: 'f_start_running', source: 'start', target: 'running' },
  { id: 'f_running_close', source: 'running', target: 'close' },
  { id: 'f_completed', source: 'close', target: 'finish', condition: outcomeIs('completed') },
  {
    id: 'f_close_cancelled',
    source: 'close',
    target: 'cancelled',
    condition: outcomeIs('cancelled'),
  },
  { id: 'f_end_due', source: 'end_due', target: 'finish' },
  { id: 'f_finish_done', source: 'finish', target: 'done' },
  { id: 'f_revise_resubmit', source: 'revise', target: 'resubmit' },
  {
    id: 'f_resubmitted',
    source: 'resubmit',
    target: 'review',
    condition: outcomeIs('resubmitted'),
  },
  { id: 'f_withdrawn', source: 'resubmit', target: 'withdrawn', condition: outcomeIs('withdrawn') },
];

export const campaignApproval: Design = {
  key: 'BPM-CAMPAIGN-01',
  name: 'تأیید و اجرای کمپین',
  nodes: NODES,
  edges: EDGES,
};
