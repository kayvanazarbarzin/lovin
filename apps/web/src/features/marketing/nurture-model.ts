// Nurture programs in the web app (T-515 over T-514): the API's program, the step rows of the
// editor (every value a string while typed) and their conversion to the API's steps. Steps are
// numbered from 1 on the page; a branch target is a later step number, or one past the last for
// "end of the program". The API checks everything again.
export const STEP_TYPES = ['wait', 'send', 'branch', 'exit'] as const;
export const CHANNELS = ['email', 'bale', 'telegram', 'rubika'] as const;
export const SIGNALS = ['link_clicked', 'form_submitted', 'deal_won'] as const;
export type StepType = (typeof STEP_TYPES)[number];

export interface ApiStep {
  type: StepType;
  hours?: number;
  channel?: string;
  account_id?: string;
  subject?: string;
  text?: string;
  link_code?: string;
  event?: string;
  within_hours?: number;
  then?: number;
  else?: number;
}

export interface NurtureProgram {
  id: string;
  business_unit_id: string;
  name: string;
  status: 'draft' | 'active' | 'paused';
  trigger_event: string | null;
  exit_on: string | null;
  topic: string | null;
  max_per_hour: number | null;
  current_version: number;
  steps: ApiStep[];
  enrollments: { active: number; exited: number };
}

export interface StepRow {
  type: StepType;
  hours: string;
  channel: string;
  account_id: string;
  subject: string;
  text: string;
  link_code: string;
  event: string;
  then: string;
  else: string;
}

export const blankRow = (type: StepType = 'wait'): StepRow => ({
  type,
  hours: '24',
  channel: 'email',
  account_id: '',
  subject: '',
  text: '',
  link_code: '',
  event: 'link_clicked',
  then: '',
  else: '',
});

export function rowOf(step: ApiStep): StepRow {
  const row = blankRow(step.type);
  const hours = step.type === 'branch' ? step.within_hours : step.hours;
  return {
    ...row,
    hours: hours === undefined ? row.hours : String(hours),
    channel: step.channel ?? row.channel,
    account_id: step.account_id ?? '',
    subject: step.subject ?? '',
    text: step.text ?? '',
    link_code: step.link_code ?? '',
    event: step.event ?? row.event,
    then: step.then === undefined ? '' : String(step.then + 1),
    else: step.else === undefined ? '' : String(step.else + 1),
  };
}

const whole = (value: string, min: number, max: number) => {
  const number = Number(value);
  return Number.isInteger(number) && number >= min && number <= max ? number : null;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function sendOf(row: StepRow): ApiStep | null {
  if (!UUID.test(row.account_id) || !row.text.trim()) return null;
  if (row.link_code && !/^[0-9A-Za-z]{8}$/u.test(row.link_code)) return null;
  return {
    type: 'send',
    channel: row.channel,
    account_id: row.account_id,
    text: row.text.trim(),
    ...(row.subject.trim() ? { subject: row.subject.trim() } : {}),
    ...(row.link_code ? { link_code: row.link_code } : {}),
  };
}

/** The step of row `index` (0-based) of `count`, or null when a value is missing or invalid. */
function stepOf(row: StepRow, index: number, count: number): ApiStep | null {
  if (row.type === 'exit') return { type: 'exit' };
  const hours = whole(row.hours, 1, 8760);
  if (row.type === 'wait') return hours === null ? null : { type: 'wait', hours };
  if (row.type === 'send') return sendOf(row);
  const then = whole(row.then, index + 2, count + 1);
  const otherwise = whole(row.else, index + 2, count + 1);
  if (hours === null || then === null || otherwise === null) return null;
  return {
    type: 'branch',
    event: row.event,
    within_hours: hours,
    then: then - 1,
    else: otherwise - 1,
  };
}

/** The API's steps, or the 1-based numbers of the rows that are not valid. */
export function stepsOf(
  rows: StepRow[],
): { ok: true; steps: ApiStep[] } | { ok: false; invalid: number[] } {
  const steps = rows.map((row, index) => stepOf(row, index, rows.length));
  const invalid = steps.flatMap((step, index) => (step ? [] : [index + 1]));
  if (!rows.length) return { ok: false, invalid: [1] };
  return invalid.length ? { ok: false, invalid } : { ok: true, steps: steps as ApiStep[] };
}
