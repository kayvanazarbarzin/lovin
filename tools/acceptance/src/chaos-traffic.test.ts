import { describe, expect, it } from 'vitest';
import { phases, trafficChecks } from './chaos-traffic.ts';
import type { Sample } from './load-mix.ts';

const sample = (at: number, name: Sample['name'], ms: number, status = 200): Sample => ({
  name,
  ms,
  status,
  at,
});

describe('chaos traffic phases (T-418)', () => {
  const samples = [
    sample(1_000, 'lead_list', 100),
    sample(2_000, 'lead_create', 300),
    sample(10_000, 'lead_list', 200),
    sample(11_000, 'inbox_reply', 400),
    sample(19_999, 'board', 150),
    sample(25_000, 'dashboard', 900), // between outages: in no window
  ];
  const outages = [{ name: 'PBX', window: { from: 10_000, to: 20_000 } }];

  it('splits by send time: baseline up to the first stop, then each outage window', () => {
    const split = phases(samples, outages);
    expect(split.map((phase) => [phase.name, phase.summary.all.count])).toEqual([
      ['baseline', 2],
      ['PBX', 3],
    ]);
    expect(split[1]?.summary.read.p95).toBe(200);
  });

  it('judges only the outage phases against NFR-004 and failed answers', () => {
    const ok = trafficChecks(phases(samples, outages));
    expect(ok.map((check) => check.ok)).toEqual([true, true, true]);
    const slow = [...samples, sample(12_000, 'lead_list', 700), sample(13_000, 'board', 0, 0)];
    const failed = trafficChecks(phases(slow, outages));
    expect(failed.map((check) => [check.name, check.ok])).toEqual([
      ['PBX: read p95 within NFR-004', false],
      ['PBX: write p95 within NFR-004', true],
      ['PBX: API kept answering', false],
    ]);
  });
});
