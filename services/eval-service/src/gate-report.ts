// The gate's Markdown report (T-406): written by `pnpm eval:gate` for CI logs and job summaries.
import type { GateReport } from './gate.ts';

const number = (value: number | null) => (value === null ? '—' : value.toFixed(2));

export function gateMarkdown(title: string, report: GateReport) {
  const { cases } = report;
  const lines = [
    `## EVAL gate — ${title}: ${report.passed ? 'PASS' : 'FAIL'}`,
    '',
    `Cases: ${cases.done}/${cases.total} done (minimum ${report.minCases}), ` +
      `${cases.failed} failed, ${cases.unfinished} unfinished, ${cases.critical} critical.`,
    `Tolerance: a judge's mean may drop by ${report.tolerance} from the baseline.`,
    '',
    '| Judge | Mean | Cases | Baseline | Minimum | Result |',
    '|---|---|---|---|---|---|',
    ...report.judges.map(
      (row) =>
        `| ${row.judge} | ${number(row.mean)} | ${row.count} | ${number(row.baseline)} | ` +
        `${number(row.minimum)} | ${row.passed ? 'pass' : 'fail'} |`,
    ),
  ];
  if (report.reasons.length) {
    lines.push('', 'Reasons:');
    for (const reason of report.reasons)
      lines.push(`- ${reason.code}${reason.judge ? ` (${reason.judge})` : ''}`);
  }
  return lines.join('\n') + '\n';
}
