// T-414: a restore never writes over a cluster — it refuses before touching pgBackRest.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { restoreDatabase } from './restore.ts';

let dir = '';
afterEach(() => rm(dir, { recursive: true, force: true }));

describe('restoreDatabase', () => {
  it('refuses a data directory that already holds a cluster', async () => {
    dir = await mkdtemp(join(tmpdir(), 'lavin-restore-'));
    await writeFile(join(dir, 'PG_VERSION'), '16\n');
    const repo = { path: join(dir, 'repo'), key: 'k'.repeat(32), pgData: dir, socketDir: dir };
    await expect(restoreDatabase(repo)).rejects.toThrow(/already holds a cluster/);
  });
});
