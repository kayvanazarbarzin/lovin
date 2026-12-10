// The NFR-004 report of `pnpm load:run` (T-415): the run's figures against the PRD budgets (read
// p95 < 500 ms, write p95 < 1000 ms, KPI-03 p95 < 5 s, errors < 1 %), and the server they ran on.
import type { Figures, Summary } from './load-mix.ts';

export interface LoadResult {
  plan: { rate: number; warmupSeconds: number; seconds: number; users: Record<string, number> };
  seeded: { leads: number; conversations: number; drafts: number };
  seedSeconds: number;
  started: string;
  issued: number;
  skipped: Record<string, number>;
  measuredSeconds: number;
  achievedRate: number;
  summary: Summary;
  kpi03: Figures;
}

export interface Usage {
  container: string;
  cpuPeak: number;
  cpuMean: number;
  memPeakMiB: number;
}

export interface Server {
  host: string;
  dockerCpus: number;
  dockerMemGiB: number;
  os: string;
}

export function checks(result: LoadResult) {
  const { summary, kpi03 } = result;
  return [
    { name: 'read p95 < 500 ms', value: `${summary.read.p95} ms`, ok: summary.read.p95 < 500 },
    { name: 'write p95 < 1000 ms', value: `${summary.write.p95} ms`, ok: summary.write.p95 < 1000 },
    {
      name: 'KPI-03 p95 < 5 s',
      value: `${kpi03.p95} ms (${kpi03.count} cards)`,
      ok: kpi03.count > 0 && kpi03.p95 < 5000,
    },
    {
      name: 'error rate < 1 %',
      value: `${(summary.errorRate * 100).toFixed(2)} %`,
      ok: summary.errorRate < 0.01,
    },
    {
      name: 'rate held (≥ 95 % of the target)',
      value: `${result.achievedRate.toFixed(1)} req/s`,
      ok: result.achievedRate >= 0.95 * result.plan.rate,
    },
  ];
}

const size = (bytes: number) => (bytes ? `${(bytes / 1024).toFixed(1)}` : '–');
const row = (name: string, item: Figures) =>
  `| ${name} | ${item.count} | ${item.errors} | ${item.p50} | ${item.p95} | ${item.p99} | ${item.max} | ${size(item.meanBytes)} |`;

export function renderReport(input: { result: LoadResult; usage: Usage[]; server: Server }) {
  const { result, usage, server } = input;
  const verdicts = checks(result);
  const passed = verdicts.every((item) => item.ok);
  const users = Object.entries(result.plan.users)
    .map(([group, count]) => `${count} ${group}`)
    .join(', ');
  const skipped = Object.entries(result.skipped).map(([name, count]) => `${name} ${count}`);
  return [
    `# NFR-004 load run — ${passed ? 'PASS' : 'FAIL'}`,
    '',
    `Started ${result.started}; ${result.plan.rate} req/s target, ${result.plan.warmupSeconds} s warm-up (not counted) + ${result.plan.seconds} s measured; ${users} users; seeded ${result.seeded.leads} leads, ${result.seeded.conversations} conversations, ${result.seeded.drafts} drafts in ${result.seedSeconds} s.`,
    `Sent ${result.issued} requests; measured ${result.summary.all.count} at ${result.achievedRate.toFixed(1)} req/s; skipped (no free user or card): ${skipped.length ? skipped.join(', ') : 'none'}.`,
    '',
    '| Check | Value | Result |',
    '|---|---|---|',
    ...verdicts.map((item) => `| ${item.name} | ${item.value} | ${item.ok ? 'PASS' : 'FAIL'} |`),
    '',
    '| Class | Count | Errors | p50 ms | p95 ms | p99 ms | max ms | mean KiB |',
    '|---|---|---|---|---|---|---|---|',
    ...Object.entries(result.summary.classes).map(([name, item]) => row(name, item)),
    row('**reads**', result.summary.read),
    row('**writes**', result.summary.write),
    row('KPI-03 move → next card', result.kpi03),
    '',
    `Server: ${server.host}; Docker VM ${server.dockerCpus} CPUs, ${server.dockerMemGiB.toFixed(1)} GiB (${server.os}); every container of the project and the load generator share it.`,
    '',
    '| Container | CPU peak % | CPU mean % | Memory peak MiB |',
    '|---|---|---|---|',
    ...usage.map(
      (item) =>
        `| ${item.container} | ${item.cpuPeak.toFixed(0)} | ${item.cpuMean.toFixed(0)} | ${item.memPeakMiB.toFixed(0)} |`,
    ),
    '',
  ].join('\n');
}
