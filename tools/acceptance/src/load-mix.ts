// The NFR-004 load mix (T-415) as plain data and arithmetic, kept apart from the HTTP so it can be
// unit tested: which request classes run, their share of the 50 req/s, who may send them, and the
// summary (quantiles, error rate) the report is built from.

export type Group = 'agent' | 'manager' | 'reviewer';
export type ClassName =
  | 'lead_list'
  | 'board'
  | 'inbox_list'
  | 'inbox_thread'
  | 'dashboard'
  | 'lead_create'
  | 'inbox_reply'
  | 'card_transition';

export interface RequestClass {
  name: ClassName;
  kind: 'read' | 'write';
  /** Share of all requests, in percent; the shares add up to 100. */
  weight: number;
  /** The users who send it (their role allows it at their scope). */
  groups: Group[];
}

/** Reads 80 %, writes 20 % (PRD NFR-004 «بار ترکیبی»). */
export const MIX: RequestClass[] = [
  { name: 'lead_list', kind: 'read', weight: 20, groups: ['agent', 'manager'] },
  { name: 'board', kind: 'read', weight: 15, groups: ['reviewer'] },
  { name: 'inbox_list', kind: 'read', weight: 20, groups: ['agent', 'manager'] },
  { name: 'inbox_thread', kind: 'read', weight: 10, groups: ['agent'] },
  { name: 'dashboard', kind: 'read', weight: 15, groups: ['manager', 'reviewer'] },
  { name: 'lead_create', kind: 'write', weight: 8, groups: ['agent'] },
  { name: 'inbox_reply', kind: 'write', weight: 9, groups: ['agent'] },
  { name: 'card_transition', kind: 'write', weight: 3, groups: ['reviewer'] },
];

/** 200 concurrent users: sales agents, their managers, and content reviewers. */
export const USERS: Record<Group, number> = { agent: 120, manager: 40, reviewer: 40 };

/**
 * A fixed rotation of 100 slots with each class as often as its weight, interleaved (largest
 * remainder first), so any window of the run has the mix and two runs send the same sequence.
 */
export function rotation(mix: RequestClass[] = MIX): ClassName[] {
  const total = mix.reduce((sum, item) => sum + item.weight, 0);
  if (total !== 100) throw new Error(`the mix adds up to ${total} %, not 100 %`);
  const credit = new Map(mix.map((item) => [item.name, 0]));
  const slots: ClassName[] = [];
  for (let slot = 0; slot < 100; slot += 1) {
    for (const item of mix) credit.set(item.name, (credit.get(item.name) ?? 0) + item.weight);
    const next = mix.reduce((best, item) =>
      (credit.get(item.name) ?? 0) > (credit.get(best.name) ?? 0) ? item : best,
    );
    credit.set(next.name, (credit.get(next.name) ?? 0) - 100);
    slots.push(next.name);
  }
  return slots;
}

/** Nearest-rank quantile of sorted values (as the KPI-03 test of T-101). */
export function quantile(sorted: number[], q: number) {
  if (sorted.length === 0) return Number.NaN;
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)] ?? Number.NaN;
}

export interface Sample {
  name: ClassName;
  ms: number;
  /** HTTP status; 0 = no answer (network error or timeout). */
  status: number;
  /** Response body size: shows the reads returned data, not empty lists. */
  bytes?: number;
  /** When it was sent (epoch ms); the chaos run splits its traffic into phases by it (T-418). */
  at?: number;
}

export interface Figures {
  count: number;
  errors: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  /** Mean response body in bytes; 0 when not recorded. */
  meanBytes: number;
}

export function figures(samples: { ms: number; status: number; bytes?: number }[]): Figures {
  const sorted = samples.map((sample) => sample.ms).sort((a, b) => a - b);
  const errors = samples.filter((sample) => sample.status === 0 || sample.status >= 400).length;
  const round = (value: number) => Math.round(value);
  return {
    count: samples.length,
    errors,
    p50: round(quantile(sorted, 0.5)),
    p95: round(quantile(sorted, 0.95)),
    p99: round(quantile(sorted, 0.99)),
    max: round(sorted.at(-1) ?? Number.NaN),
    meanBytes: samples.length
      ? round(samples.reduce((sum, sample) => sum + (sample.bytes ?? 0), 0) / samples.length)
      : 0,
  };
}

export interface Summary {
  classes: Record<string, Figures>;
  read: Figures;
  write: Figures;
  all: Figures;
  errorRate: number;
}

export function summarize(samples: Sample[], mix: RequestClass[] = MIX): Summary {
  const kindOf = new Map(mix.map((item) => [item.name, item.kind]));
  const classes = Object.fromEntries(
    mix.map((item) => [item.name, figures(samples.filter((sample) => sample.name === item.name))]),
  );
  const all = figures(samples);
  return {
    classes,
    read: figures(samples.filter((sample) => kindOf.get(sample.name) === 'read')),
    write: figures(samples.filter((sample) => kindOf.get(sample.name) === 'write')),
    all,
    errorRate: all.count ? all.errors / all.count : 0,
  };
}
