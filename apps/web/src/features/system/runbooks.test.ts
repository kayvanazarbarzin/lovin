import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isMessageKey } from '@lavin/i18n';
import { describe, expect, it } from 'vitest';
import { isRunbook, readRunbook, RUNBOOKS, runbookTitle } from './runbooks.ts';

const folder = fileURLToPath(new URL('../../../../../docs/ops/runbooks/', import.meta.url));

describe('runbooks', () => {
  it('lists exactly the runbook files of docs/ops/runbooks, each with a title', () => {
    const files = readdirSync(folder)
      .filter((name) => name.endsWith('.md') && name !== 'README.md')
      .map((name) => name.slice(0, -3));
    expect([...RUNBOOKS].sort()).toEqual(files.sort());
    for (const slug of RUNBOOKS) expect(isMessageKey(runbookTitle(slug))).toBe(true);
  });

  it('reads a runbook from the checkout, from its root or from apps/web', async () => {
    const root = fileURLToPath(new URL('../../../../../', import.meta.url));
    const web = fileURLToPath(new URL('../../../', import.meta.url));
    for (const from of [root, web])
      expect(await readRunbook('pbx-down', from)).toMatch(/^# قطع مرکز تلفن/);
  });

  it('accepts only listed names', () => {
    expect(isRunbook('break-glass')).toBe(true);
    for (const slug of ['../../.env', 'README', 'break-glass.md', ''])
      expect(isRunbook(slug)).toBe(false);
  });
});
