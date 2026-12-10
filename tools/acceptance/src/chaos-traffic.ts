// KPI-09 chaos run (T-418): the API traffic (the T-415 mix) split into phases by send time — the
// baseline before the first outage and each outage's window — and judged per outage: the flows the
// outage does not touch (CRM, BPM, inbox) stay within NFR-004 and keep answering.
import { summarize, type Sample, type Summary } from './load-mix.ts';
import type { Check } from './chaos-outage.ts';

export interface Phase {
  name: string;
  from: number;
  to: number;
  summary: Summary;
}

/** NFR-004: reads p95 < 500 ms, writes p95 < 1 s. */
const READ_P95_MS = 500;
const WRITE_P95_MS = 1000;
/** Failed answers (no answer, 4xx, 5xx) allowed in an outage window. */
const MAX_ERROR_RATE = 0.001;

export function phaseOf(samples: Sample[], window: { name: string; from: number; to: number }) {
  const inside = samples.filter(
    (sample) => (sample.at ?? 0) >= window.from && (sample.at ?? 0) < window.to,
  );
  return { ...window, summary: summarize(inside) };
}

export function phases(
  samples: Sample[],
  outages: { name: string; window: { from: number; to: number } }[],
) {
  const first = Math.min(...samples.map((sample) => sample.at ?? Number.POSITIVE_INFINITY));
  const baseline = { name: 'baseline', from: first, to: outages[0]?.window.from ?? Date.now() };
  return [baseline, ...outages.map((outage) => ({ name: outage.name, ...outage.window }))].map(
    (window) => phaseOf(samples, window),
  );
}

/** Per outage phase (the baseline is the comparison, not judged). */
export function trafficChecks(all: Phase[]): Check[] {
  return all.slice(1).flatMap(({ name, summary }) => {
    const { read, write, all: total, errorRate } = summary;
    return [
      {
        name: `${name}: read p95 within NFR-004`,
        ok: read.count > 0 && read.p95 < READ_P95_MS,
        detail: `${read.p95} ms over ${read.count} reads (limit ${READ_P95_MS} ms)`,
      },
      {
        name: `${name}: write p95 within NFR-004`,
        ok: write.count > 0 && write.p95 < WRITE_P95_MS,
        detail: `${write.p95} ms over ${write.count} writes (limit ${WRITE_P95_MS} ms)`,
      },
      {
        name: `${name}: API kept answering`,
        ok: total.count > 0 && errorRate <= MAX_ERROR_RATE,
        detail: `${total.errors} failed of ${total.count} (limit ${MAX_ERROR_RATE * 100} %)`,
      },
    ];
  });
}
