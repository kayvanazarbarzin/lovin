// Turns a Claude Code session transcript (.jsonl) into readable Markdown: only what the owner typed
// and the text Claude answered. Tool calls, tool output, thinking, subagents and system notices are
// left out, which also keeps command output (that may quote secrets) out of the export.

export type Turn = { role: 'question' | 'answer'; at: string; text: string };
export type Session = { id: string; title: string; startedAt: string; turns: Turn[] };
export type IndexEntry = { file: string; title: string };

type Block = { type: string; text?: string; thinking?: string };
type Entry = {
  type?: string;
  timestamp?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  // Set on the progress lines shown to the owner between tool calls, which Claude Code stores as
  // thinking blocks; real thinking never has it.
  staysIfReplyIsCut?: boolean;
  origin?: { kind?: string };
  aiTitle?: string;
  summary?: string;
  message?: { content?: string | Block[] };
};

export const SESSION_FILE = /^\d{4}-\d{2}-\d{2}_\d{4}_[0-9a-f]{8}\.md$/;
const HIDDEN_TAGS = /<(system-reminder|ide_[a-z_]+)>[\s\S]*?<\/\1>/g;
const LABELS = { question: '## پرسش', answer: '### پاسخ' } as const;

function parseLine(line: string): Entry | undefined {
  try {
    return JSON.parse(line) as Entry;
  } catch {
    return undefined;
  }
}

function textOf(content: string | Block[] | undefined, withUpdates = false): string {
  if (typeof content === 'string') return content;
  const texts = (content ?? []).map((block) => {
    if (block.type === 'text') return block.text ?? '';
    return withUpdates && block.type === 'thinking' ? (block.thinking ?? '') : '';
  });
  return texts.filter(Boolean).join('\n\n');
}

// A slash command is stored as tags; show it the way it was typed.
function cleanQuestion(raw: string): string {
  const command = /<command-name>([^<]*)<\/command-name>/.exec(raw)?.[1];
  if (command === undefined) return raw.replace(HIDDEN_TAGS, '').trim();
  const args = /<command-args>([^<]*)<\/command-args>/.exec(raw)?.[1] ?? '';
  return `\`${`${command} ${args}`.trim()}\``;
}

function turnOf(entry: Entry): Turn | undefined {
  const at = entry.timestamp ?? '';
  const content = entry.message?.content;
  if (entry.isSidechain || entry.isMeta || entry.isCompactSummary) return undefined;
  if (entry.type === 'user' && entry.origin?.kind === 'human')
    return { role: 'question', at, text: cleanQuestion(textOf(content)) };
  if (entry.type === 'assistant')
    return { role: 'answer', at, text: textOf(content, entry.staysIfReplyIsCut).trim() };
  return undefined;
}

// Claude writes one answer as several records (text between tool calls); join them.
function addTurn(turns: Turn[], turn: Turn) {
  const last = turns.at(-1);
  if (last?.role === 'answer' && turn.role === 'answer') last.text += `\n\n${turn.text}`;
  else turns.push(turn);
}

function oneLine(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export function parseSession(id: string, jsonl: string): Session {
  const turns: Turn[] = [];
  let title = '';
  for (const line of jsonl.split('\n')) {
    const entry = parseLine(line);
    if (!entry) continue;
    if (entry.type === 'ai-title' && entry.aiTitle) title = entry.aiTitle;
    if (entry.type === 'summary' && entry.summary && !title) title = entry.summary;
    const turn = turnOf(entry);
    if (turn?.text) addTurn(turns, turn);
  }
  const firstQuestion = turns.find((turn) => turn.role === 'question')?.text ?? id;
  return { id, title: oneLine(title || firstQuestion, 80), startedAt: turns[0]?.at ?? '', turns };
}

// Local time of the machine, as the owner saw it while chatting.
export function localTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fileName(session: Session): string {
  const stamp = localTime(session.startedAt).replace(' ', '_').replace(':', '');
  return `${stamp}_${session.id.slice(0, 8)}.md`;
}

// dir="auto" lets a Persian message read right-to-left and an English one left-to-right.
export function toMarkdown(session: Session): string {
  const head = [`# ${session.title}`, `- نشست: \`${session.id}\``];
  const turns = session.turns.map((turn) => [
    `${LABELS[turn.role]} · ${localTime(turn.at)}`,
    '<div dir="auto">',
    turn.text,
    '</div>',
  ]);
  return [...head, ...turns.flat()].join('\n\n') + '\n';
}

export function indexMarkdown(entries: IndexEntry[]): string {
  const rows = [...entries]
    .sort((a, b) => b.file.localeCompare(a.file))
    .map(({ file, title }) => {
      const when = `${file.slice(0, 10)} ${file.slice(11, 13)}:${file.slice(13, 15)}`;
      return `| ${when} | [${title.replace(/[|[\]]/g, '\\$&')}](${file}) |`;
    });
  const head = ['# گفت‌وگوها با Claude', '', 'ساخته‌شده با `pnpm chats:export`.', ''];
  return [...head, '| زمان | عنوان |', '| --- | --- |', ...rows].join('\n') + '\n';
}
