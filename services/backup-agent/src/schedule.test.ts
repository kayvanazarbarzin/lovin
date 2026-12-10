import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { dueBackup } from './schedule.ts';
import { disableSpool, enableSpool, pushSpool, waiting } from './spool.ts';

const now = new Date('2026-12-10T12:00:00Z');
const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const schedule = { enabled: true, interval_minutes: 60, full_every: 3 };
const due = (history: Parameters<typeof dueBackup>[0]['history'], forceFull = false) =>
  dueBackup({ schedule, history, now, forceFull });

describe('dueBackup (T-413)', () => {
  it('starts with a full backup, then incrementals until every full_every-th', () => {
    expect(due({ lastSuccessAt: null, lastAttemptAt: null, sinceFull: null })).toBe('full');
    const hourAgo = minutesAgo(61);
    expect(due({ lastSuccessAt: hourAgo, lastAttemptAt: hourAgo, sinceFull: 0 })).toBe('incr');
    expect(due({ lastSuccessAt: hourAgo, lastAttemptAt: hourAgo, sinceFull: 1 })).toBe('incr');
    expect(due({ lastSuccessAt: hourAgo, lastAttemptAt: hourAgo, sinceFull: 2 })).toBe('full');
    expect(due({ lastSuccessAt: hourAgo, lastAttemptAt: hourAgo, sinceFull: 0 }, true)).toBe(
      'full',
    );
  });
  it('waits for the interval, retries a failure after five minutes, and never runs when off', () => {
    expect(
      due({ lastSuccessAt: minutesAgo(30), lastAttemptAt: minutesAgo(30), sinceFull: 0 }),
    ).toBe(null);
    const failed = { lastSuccessAt: minutesAgo(90), sinceFull: 0 };
    expect(due({ ...failed, lastAttemptAt: minutesAgo(2) })).toBe(null);
    expect(due({ ...failed, lastAttemptAt: minutesAgo(6) })).toBe('incr');
    const off = { ...schedule, enabled: false };
    const history = { lastSuccessAt: null, lastAttemptAt: null, sinceFull: null };
    expect(dueBackup({ schedule: off, history, now, forceFull: true })).toBe(null);
  });
});

describe('WAL spool (T-413)', () => {
  let dir = '';
  afterEach(async () => rm(dir, { recursive: true, force: true }));

  it('pushes finished WAL files in order and drops them when backups are turned off', async () => {
    dir = join(await mkdtemp(join(tmpdir(), 'lavin-spool-')), 'wal-spool');
    expect(await enableSpool(dir)).toBe(true);
    expect(await enableSpool(dir)).toBe(false);
    const names = [
      '000000010000000000000002',
      '000000010000000000000001',
      '000000010000000000000001.00000028.backup',
      '00000002.history',
      '000000010000000000000003.part',
      'unrelated.txt',
    ];
    for (const name of names) await writeFile(join(dir, name), 'wal');
    expect(await waiting(dir)).toEqual([
      '000000010000000000000001',
      '000000010000000000000001.00000028.backup',
      '000000010000000000000002',
      '00000002.history',
    ]);
    const pushed: string[] = [];
    await pushSpool(dir, async (file) => void pushed.push(file.slice(dir.length + 1)));
    expect(pushed).toHaveLength(4);
    await writeFile(join(dir, '000000010000000000000004'), 'wal');
    await disableSpool(dir);
    expect((await readdir(dir)).sort()).toEqual(['000000010000000000000003.part', 'unrelated.txt']);
  });
});
