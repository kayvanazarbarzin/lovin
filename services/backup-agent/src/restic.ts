// restic (BSD-2) for the files (T-413): one repository per target folder, encrypted (AES-256) with
// the backup key file, snapshots tagged `lavin` under a fixed host name (container names change),
// kept by count. The key reaches restic as a file path only.
import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export interface FileRepository {
  path: string;
  keyFile: string;
  cacheDir: string;
}

export async function restic(repo: FileRepository, args: string[]) {
  const env = {
    PATH: process.env['PATH'],
    HOME: process.env['HOME'],
    RESTIC_REPOSITORY: repo.path,
    RESTIC_PASSWORD_FILE: repo.keyFile,
    RESTIC_CACHE_DIR: repo.cacheDir,
  };
  return (await run('restic', args, { env, maxBuffer: 16 * 1024 * 1024 })).stdout;
}

export async function ensureFileRepository(repo: FileRepository) {
  try {
    await access(join(repo.path, 'config'));
  } catch {
    await restic(repo, ['init']);
  }
}

/** A snapshot of `paths`; then snapshots beyond the newest `keep` are forgotten and pruned. */
export async function snapshot(repo: FileRepository, input: { paths: string[]; keep: number }) {
  const output = await restic(repo, [
    'backup',
    '--json',
    '--tag',
    'lavin',
    '--host',
    'lavin',
    ...input.paths,
  ]);
  const summary = output
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map(
      (line) =>
        JSON.parse(line) as {
          message_type?: string;
          snapshot_id?: string;
          total_bytes_processed?: number;
        },
    )
    .find((message) => message.message_type === 'summary');
  if (!summary?.snapshot_id) throw new Error('restic reported no snapshot');
  await restic(repo, ['forget', '--tag', 'lavin', '--keep-last', String(input.keep), '--prune']);
  return { label: summary.snapshot_id, size: summary.total_bytes_processed ?? 0 };
}
