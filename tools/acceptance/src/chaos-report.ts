// The KPI-09 report of `pnpm chaos:run` (T-418): per outage the alerting and recovery times and the
// checks, the API traffic per phase against NFR-004, and the end-of-run exactly-once checks. PASS
// only when every check holds.
import type { Check, OutageResult } from './chaos-outage.ts';
import type { Phase } from './chaos-traffic.ts';

export interface ChaosResult {
  started: string;
  rate: number;
  users: number;
  achievedRate: number;
  skipped: Record<string, number>;
  phases: Phase[];
  outages: OutageResult[];
  traffic: Check[];
  final: Check[];
}

export const allChecks = (result: ChaosResult) => [
  ...result.outages.flatMap((outage) => outage.checks),
  ...result.traffic,
  ...result.final,
];

const seconds = (value: number | null) => (value === null ? '–' : `${value} s`);
const checkRow = (check: Check) =>
  `| ${check.name} | ${check.detail} | ${check.ok ? 'PASS' : 'FAIL'} |`;

function phaseRow(phase: Phase) {
  const { read, write, all } = phase.summary;
  const length = Math.round((phase.to - phase.from) / 1000);
  return `| ${phase.name} | ${length} s | ${all.count} | ${read.p50} / ${read.p95} | ${write.p50} / ${write.p95} | ${all.errors} |`;
}

function outageRow(outage: OutageResult) {
  const times = [outage.healthDownS, outage.alertFiredS, outage.alertMailS, outage.recoveryS];
  return `| ${outage.name} | \`${outage.service}\` | ${times.map(seconds).join(' | ')} |`;
}

function outageSection(outage: OutageResult) {
  return [
    `### ${outage.name} (\`${outage.service}\` stopped)`,
    '',
    '| Check | Value | Result |',
    '|---|---|---|',
    ...outage.checks.map(checkRow),
    '',
  ];
}

export function renderChaosReport(result: ChaosResult) {
  const passed = allChecks(result).every((check) => check.ok);
  const skipped = Object.entries(result.skipped).map(([name, count]) => `${name} ${count}`);
  return [
    `# KPI-09 chaos run — ${passed ? 'PASS' : 'FAIL'}`,
    '',
    `Started ${result.started}; the T-415 mix at ${result.rate} req/s by ${result.users} users throughout (achieved ${result.achievedRate.toFixed(1)} req/s; skipped: ${skipped.length ? skipped.join(', ') : 'none'}); outages one after another, each stopped under that traffic.`,
    '',
    '| Outage | Stopped | Health down | Alert fired | Alert mail | Recovery |',
    '|---|---|---|---|---|---|',
    ...result.outages.map(outageRow),
    '',
    "Health down, alert fired and alert mail count from the stop (the mail outage's alert mail from the restart: it needs the mail server); recovery from the restart until everything waiting was sent (PBX: connected again and the open calls resynced).",
    '',
    ...result.outages.flatMap(outageSection),
    '### API traffic per phase (unaffected flows: CRM, BPM, inbox)',
    '',
    '| Phase | Length | Requests | Read p50 / p95 ms | Write p50 / p95 ms | Failed |',
    '|---|---|---|---|---|---|',
    ...result.phases.map(phaseRow),
    '',
    '| Check | Value | Result |',
    '|---|---|---|',
    ...result.traffic.map(checkRow),
    '',
    '### After the traffic',
    '',
    '| Check | Value | Result |',
    '|---|---|---|',
    ...result.final.map(checkRow),
    '',
  ].join('\n');
}
