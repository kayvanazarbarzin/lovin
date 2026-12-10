// pnpm eval:gate (PRD EVL-005, T-406): the regression gate for CI and operators. Prints a Markdown
// report; exit 0 = pass, 1 = the gate failed, 2 = bad arguments or input.
//   --suite <key>    fixture suite services/eval-service/suites/<key>.json (offline, no model)
//   --file <path>    any fixture suite file
//   --run <uuid>     a stored run (any target, e.g. local_chat) against its suite's approved
//                    baseline; reads POSTGRES_* and LAVIN_APP_DB_PASSWORD from the environment
//   --report <path>  also append the report there (CI: $GITHUB_STEP_SUMMARY)
import { appendFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { loadDatabaseConfig } from './config.ts';
import { gateFile } from './gate-file.ts';
import { loadRunGate } from './gate-load.ts';
import { gateMarkdown } from './gate-report.ts';

const SUITES = fileURLToPath(new URL('../suites/', import.meta.url));
const SUITE_KEY = /^[a-z0-9][a-z0-9-]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class UsageError extends Error {}

async function fromRun(runId: string) {
  if (!UUID.test(runId)) throw new UsageError('--run needs a run id (uuid)');
  const pool = new pg.Pool({ ...loadDatabaseConfig(process.env), max: 1 });
  try {
    const gate = await loadRunGate(pool, { runId, tenantId: null });
    if (!gate) throw new UsageError(`run ${runId} not found`);
    return { title: `run ${runId}`, report: gate.report };
  } finally {
    await pool.end();
  }
}

async function fromFile(path: string) {
  const { key, report } = await gateFile(path);
  return { title: `suite ${key} (fixture)`, report };
}

function choose(values: { suite?: string; file?: string; run?: string }) {
  const given = [values.suite, values.file, values.run].filter((value) => value !== undefined);
  if (given.length !== 1) throw new UsageError('give exactly one of --suite, --file, --run');
  if (values.run !== undefined) return fromRun(values.run);
  if (values.file !== undefined) return fromFile(values.file);
  if (!SUITE_KEY.test(String(values.suite))) throw new UsageError('--suite needs a suite key');
  return fromFile(`${SUITES}${values.suite}.json`);
}

async function main(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      suite: { type: 'string' },
      file: { type: 'string' },
      run: { type: 'string' },
      report: { type: 'string' },
    },
  });
  const { title, report } = await choose(values);
  const markdown = gateMarkdown(title, report);
  process.stdout.write(markdown);
  if (values.report) await appendFile(values.report, markdown);
  return report.passed ? 0 : 1;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`eval:gate: ${message}\n`);
    process.exitCode = 2;
  },
);
