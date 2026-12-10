// Operations runbooks (T-419): Persian Markdown in docs/ops/runbooks, read from the checkout the web
// server runs in, so they work offline and always match the installed version.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { MessageKey } from '@lavin/i18n';

export const RUNBOOKS = [
  'install-upgrade',
  'backup-restore',
  'secret-rotation',
  'break-glass',
  'pbx-down',
  'channel-down',
  'queue-backlog',
  'ai-rollback',
  'incident-contacts',
] as const;
export type Runbook = (typeof RUNBOOKS)[number];

export const isRunbook = (slug: string): slug is Runbook =>
  (RUNBOOKS as readonly string[]).includes(slug);

export const runbookTitle = (slug: Runbook) =>
  `system.runbook.${slug.replaceAll('-', '_')}` as MessageKey;

export const runbookPath = (slug: Runbook) => `docs/ops/runbooks/${slug}.md`;

/** The checkout: `pnpm web:dev` runs at its root, `next start` in apps/web. */
function repositoryRoot(from: string): string | null {
  let dir = from;
  for (let depth = 0; depth < 4; depth += 1) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    dir = dirname(dir);
  }
  return null;
}

/** The runbook's text, or null when this installation has no such file. Only listed names reach
 * the disk, so a slug can never name another path. */
export async function readRunbook(slug: Runbook, from = process.cwd()): Promise<string | null> {
  const root = repositoryRoot(from);
  if (!root) return null;
  return readFile(join(root, runbookPath(slug)), 'utf8').catch(() => null);
}
