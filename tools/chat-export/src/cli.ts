// `pnpm chats:export`: copies this repo's Claude Code conversations into chat-history/ as Markdown,
// one file per session plus README.md as the index. Claude Code deletes its own transcripts after
// `cleanupPeriodDays`, and exported files are never deleted here, so they are the copy that lasts.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileName, indexMarkdown, parseSession, SESSION_FILE, toMarkdown } from './transcript.ts';

const root = process.cwd();
const outDir = resolve(root, 'chat-history');
const configDir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
// Claude Code names a project's transcript folder after its path, every other character as '-'.
const sourceDir = join(configDir, 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'));

function writeIfChanged(path: string, content: string): boolean {
  if (existsSync(path) && readFileSync(path, 'utf8') === content) return false;
  writeFileSync(path, content);
  return true;
}

function exportSessions(): number {
  let written = 0;
  for (const name of readdirSync(sourceDir).filter((file) => file.endsWith('.jsonl'))) {
    const jsonl = readFileSync(join(sourceDir, name), 'utf8');
    const session = parseSession(name.replace(/\.jsonl$/, ''), jsonl);
    if (!session.turns.some((turn) => turn.role === 'question')) continue;
    if (writeIfChanged(join(outDir, fileName(session)), toMarkdown(session))) written += 1;
  }
  return written;
}

function writeIndex(): number {
  const files = readdirSync(outDir).filter((file) => SESSION_FILE.test(file));
  const entries = files.map((file) => {
    const firstLine = readFileSync(join(outDir, file), 'utf8').split('\n', 1)[0] ?? '';
    return { file, title: firstLine.replace(/^# /, '') };
  });
  writeIfChanged(join(outDir, 'README.md'), indexMarkdown(entries));
  return files.length;
}

if (!existsSync(sourceDir)) {
  console.error(`chats:export: no Claude Code transcripts for this folder (${sourceDir})`);
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });
const written = exportSessions();
const total = writeIndex();
console.log(`chats:export: ${written} sessions written, ${total} in chat-history/README.md`);
