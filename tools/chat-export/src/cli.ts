// `pnpm chats:export`: copies this repo's Claude Code conversations into chat-history/ as Markdown,
// one file per session plus README.md as the index. Claude Code deletes its own transcripts after
// `cleanupPeriodDays`, and exported files are never deleted here, so they are the copy that lasts.
// `--hook` exports only the session named by the hook JSON on stdin (`transcript_path`), so the
// SessionEnd hook stays well inside the short time Claude Code gives hooks when a session ends.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileName, indexMarkdown, parseSession, SESSION_FILE, toMarkdown } from './transcript.ts';

const { values } = parseArgs({ options: { hook: { type: 'boolean' } } });
const root = process.cwd();
const outDir = resolve(root, 'chat-history');
const configDir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
// Claude Code names a project's transcript folder after its path, every other character as '-'.
const sourceDir = join(configDir, 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'));

function fail(message: string): never {
  console.error(`chats:export: ${message}`);
  process.exit(1);
}

function writeIfChanged(path: string, content: string): boolean {
  if (existsSync(path) && readFileSync(path, 'utf8') === content) return false;
  writeFileSync(path, content);
  return true;
}

function transcripts(): string[] {
  if (values.hook) {
    const input = JSON.parse(readFileSync(0, 'utf8')) as { transcript_path?: unknown };
    if (typeof input.transcript_path !== 'string') fail('hook input has no transcript_path');
    return [input.transcript_path];
  }
  if (!existsSync(sourceDir)) fail(`no Claude Code transcripts for this folder (${sourceDir})`);
  const names = readdirSync(sourceDir).filter((file) => file.endsWith('.jsonl'));
  return names.map((name) => join(sourceDir, name));
}

function exportSessions(paths: string[]): number {
  let written = 0;
  for (const path of paths) {
    const session = parseSession(basename(path, '.jsonl'), readFileSync(path, 'utf8'));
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

const paths = transcripts();
mkdirSync(outDir, { recursive: true });
const written = exportSessions(paths);
const total = writeIndex();
console.log(`chats:export: ${written} sessions written, ${total} in chat-history/README.md`);
