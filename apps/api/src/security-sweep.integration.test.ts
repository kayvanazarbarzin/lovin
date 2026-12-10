// T-417 security sweep (NFR-008, AGENTS §8) over every operation of docs/api/openapi.yaml, on the
// API with every module (contract-modules.ts) and a migrated database:
//  1. no token → 401 (public operations excepted);
//  2. a signed-in user without any role → 403 on every permission-guarded operation;
//  3. another tenant's ids → 404 for an administrator holding every permission, and the same
//     status as ids nobody owns; on GET routes the owning tenant's administrator gets the row;
//  4. lists (GET without ids) never carry another tenant's ids.
// The table goes to test-results/security-sweep.md (evidence for docs/security/pentest-2026.md).
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startSweepApp, type SweepApp } from './test-support/sweep-app.ts';
import { HEADER_OVERRIDES } from './test-support/sweep-bodies.ts';
import {
  bodyOf,
  contractOperations,
  queryOf,
  type Operation,
} from './test-support/sweep-operations.ts';
import { fill } from './test-support/sweep-paths.ts';

disableRyukOnWindows();
let sweep: SweepApp;
let generated: Parameters<typeof bodyOf>[0];
// Owner reads that need an engine the sweep does not run (Corteza, object store, AI gateway).
const ENGINE_BACKED = /^\/(leads|contacts|accounts|deals|sales|meetings)\/|\/url$|\/diagnostics$/;

beforeAll(async () => {
  sweep = await startSweepApp();
  generated = sweep.app.swagger() as unknown as typeof generated;
}, 900_000);

afterAll(async () => {
  await sweep?.stop();
});

async function send(operation: Operation, url: string, who?: TestPerson) {
  const body = bodyOf(generated, operation);
  const headers: Record<string, string> = {
    ...(who?.headers ?? {}),
    'if-match': '"1"',
    'idempotency-key': randomUUID(),
    ...(body ? { 'content-type': body.type } : {}),
    ...HEADER_OVERRIDES[`${operation.method} ${operation.path}`],
  };
  const json = body?.type.includes('json');
  const payload = body && (json ? JSON.stringify(body.body) : String(body.body));
  const request = sweep.app.inject({
    method: operation.method as 'GET',
    url: '/api/v1' + url + queryOf(generated, operation),
    headers,
    ...(payload ? { payload } : {}),
  });
  const timeout = new Promise<null>((done) => setTimeout(() => done(null), 10_000));
  const response = await Promise.race([request, timeout]);
  return response ? { status: response.statusCode, text: response.body } : { status: 0, text: '' };
}

function exampleUrl(path: string) {
  return path.replace(/\{(\w+)\}/g, (_, name: string) =>
    /number/i.test(name) ? '1' : randomUUID(),
  );
}

interface Row {
  operation: Operation;
  anonymous: number;
  nobody: number | null;
  foreign: number | null;
  unowned: number | null;
  owner: number | null;
  /** Problem code of the owner's answer, when it is not a success. */
  ownerCode: string;
  leak: boolean;
  /** Start of the answer behind an unexpected status, for the report. */
  note: string;
}

async function sweepOperation(operation: Operation): Promise<Row> {
  const guarded = !['public', 'authenticated'].includes(operation.permission);
  const url = exampleUrl(operation.path);
  const row: Row = {
    operation,
    anonymous: 0,
    nobody: null,
    foreign: null,
    unowned: null,
    owner: null,
    ownerCode: '',
    leak: false,
    note: '',
  };
  row.anonymous = (await send(operation, url)).status;
  if (guarded) row.nobody = (await send(operation, url, sweep.people.nobody)).status;
  if (operation.permission === 'public') return row;
  const foreignUrl = fill(operation.path, sweep.ids);
  const stream = operation.path.endsWith('/stream');
  if (foreignUrl) {
    const foreign = await send(operation, foreignUrl, sweep.people.attacker);
    row.foreign = foreign.status;
    if (foreign.status !== 404) row.note = foreign.text.slice(0, 160);
    row.unowned = (
      await send(operation, fill(operation.path, sweep.ids, true) ?? url, sweep.people.attacker)
    ).status;
    if (operation.method === 'GET' && !stream) {
      const owned = await send(operation, foreignUrl, sweep.people.owner);
      row.owner = owned.status;
      row.ownerCode = /"code":"(\w+)"/.exec(owned.text)?.[1] ?? '';
      if (owned.status >= 300) row.note ||= owned.text.slice(0, 160);
    }
  } else if (operation.method === 'GET' && !operation.path.includes('{') && !stream) {
    const { text } = await send(operation, url, sweep.people.attacker);
    row.leak = Object.values(sweep.ids).some((id) => text.includes(id));
  }
  return row;
}

function problems(row: Row): string[] {
  const name = `${row.operation.method} ${row.operation.path}`;
  const found: string[] = [];
  const isPublic = row.operation.permission === 'public';
  if (!isPublic && row.anonymous !== 401) found.push(`${name}: no token → ${row.anonymous}`);
  if (row.nobody !== null && row.nobody !== 403) found.push(`${name}: no role → ${row.nobody}`);
  if (row.foreign !== null && row.foreign !== 404)
    found.push(`${name}: foreign id → ${row.foreign}`);
  if (row.foreign !== null && row.foreign !== row.unowned) {
    found.push(`${name}: foreign id ${row.foreign} ≠ unowned id ${row.unowned}`);
  }
  // A 404 with its own code (NO_BASELINE …) means the owner got the row, only a part is missing.
  const partMissing = row.owner === 404 && row.ownerCode !== 'NOT_FOUND';
  const ownerFails = row.owner !== null && (row.owner < 200 || row.owner > 299) && !partMissing;
  if (ownerFails && !ENGINE_BACKED.test(row.operation.path))
    found.push(`${name}: owner → ${row.owner}`);
  if (row.leak) found.push(`${name}: list carries another tenant's id`);
  return found;
}

async function report(rows: Row[], failures: string[], planned: Operation[]) {
  const cell = (value: number | null) => (value === null ? '–' : String(value));
  const lines = [
    `# Security sweep — ${new Date().toISOString()}`,
    '',
    `${rows.length} implemented operations; ${failures.length} problem(s).`,
    `In the contract but not implemented (nothing served, so nothing to sweep): ${
      planned.map((operation) => `${operation.method} ${operation.path}`).join(', ') || 'none'
    }.`,
    '',
    '| Operation | Permission | No token | No role | Foreign id | Unowned id | Owner | List leak |',
    '|---|---|---|---|---|---|---|---|',
    ...rows
      .map((row) =>
        [
          `${row.operation.method} ${row.operation.path}`,
          row.operation.permission,
          cell(row.anonymous),
          cell(row.nobody),
          cell(row.foreign),
          cell(row.unowned),
          cell(row.owner),
          row.leak ? 'LEAK' : '',
        ].join(' | '),
      )
      .map((line) => `| ${line} |`),
    '',
    ...failures.map((failure) => `- ${failure}`),
    '',
    ...rows
      .filter((row) => row.note)
      .map((row) => `- note ${row.operation.method} ${row.operation.path}: ${row.note}`),
  ];
  await mkdir('test-results', { recursive: true });
  await writeFile('test-results/security-sweep.md', lines.join('\n') + '\n');
}

describe('security sweep (T-417)', () => {
  it('denies, scopes and isolates every contract operation', async () => {
    // `pnpm openapi:diff` keeps every implemented operation in the contract; contract-only
    // operations (planned, not built) have no route to attack.
    const served = (operation: Operation) =>
      Boolean(generated.paths[operation.path]?.[operation.method.toLowerCase()]);
    const operations = await contractOperations();
    // Lists go first: a denied probe is audited in the attacker's own tenant with the id it
    // asked for, so a later audit list would show victim ids the attacker typed itself.
    const isList = (operation: Operation) =>
      operation.method === 'GET' && !operation.path.includes('{');
    const implemented = operations.filter(served);
    const ordered = [...implemented.filter(isList), ...implemented.filter((o) => !isList(o))];
    const rows: Row[] = [];
    for (const operation of ordered) rows.push(await sweepOperation(operation));
    const failures = rows.flatMap(problems);
    await report(
      rows,
      failures,
      operations.filter((operation) => !served(operation)),
    );
    expect(rows.length).toBeGreaterThan(250);
    expect(failures).toEqual([]);
  }, 900_000);
});
