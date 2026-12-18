// The task page (T-569): one card as `GET /tasks/{id}` returns it — checklist, subtasks,
// dependencies, comments, attachments and the names of its people — and the page's pure rules.
import { formatNumber, type Locale, type MessageKey } from '@lavin/i18n';
import { acceptOf, mediaTypeIn } from '../../lib/media-type.ts';
import type { Problem } from '../../lib/problems.ts';
import { UUID } from '../../lib/uuid.ts';
import type { BoardTask } from './board-model.ts';

export interface Person {
  id: string;
  display_name: string;
}

export interface ChecklistItem {
  id: string;
  title: string;
  done: boolean;
  position: number;
  version: number;
}

export type ScanStatus = 'not_scanned' | 'pending' | 'clean' | 'infected';

export interface Attachment {
  id: string;
  file_name: string;
  file_type: string;
  size_bytes: number;
  scan_status: ScanStatus;
  uploaded_by: string;
  created_at: string;
}

export interface TaskComment {
  id: string;
  author_id: string;
  body: string;
  mentions: string[];
  created_at: string;
}

/** A card this one waits for; `title` is null when the caller cannot see it. */
export interface Dependency {
  id: string;
  title: string | null;
  done: boolean;
}

export interface TaskDetail extends BoardTask {
  board_id: string;
  parent_id: string | null;
  checklist: ChecklistItem[];
  attachments: Attachment[];
  subtasks: BoardTask[];
  depends_on: Dependency[];
  comments: TaskComment[];
  people: Person[];
}

/** What a form on the page shows after its server action. */
export type FormState =
  { status: 'idle' } | { status: 'done' } | { status: 'error'; problem: Problem };

const RELATED_PAGES: Readonly<Record<string, string>> = {
  case: '/support/cases',
  deal: '/crm/deals',
  lead: '/crm/leads',
  content_draft: '/content/drafts',
  marketing_campaign: '/marketing/campaigns',
};

/** Lavin's page of the card's related record; null for a type without one. */
export function relatedHref(related: { type: string; id: string } | undefined): string | null {
  const path = related ? RELATED_PAGES[related.type] : undefined;
  return path && related && UUID.test(related.id) ? `${path}/${related.id}` : null;
}

/** A person's name from the card's people; null for someone the card does not name. */
export function nameOf(people: readonly Person[], id: string | null | undefined): string | null {
  return people.find((person) => person.id === id)?.display_name ?? null;
}

/** The people a comment may mention: everyone the card names except the caller. */
export function mentionChoices(people: readonly Person[], meId: string | undefined): Person[] {
  return people.filter((person) => person.id !== meId);
}

/** The board's other cards that this one could wait for (not itself, not already linked). */
export function dependencyChoices(detail: TaskDetail, boardCards: readonly BoardTask[]) {
  const linked = new Set([detail.id, ...detail.depends_on.map((item) => item.id)]);
  return boardCards.filter((card) => !linked.has(card.id));
}

const KILOBYTE = 1024;

/** File size as a message key and its number in the caller's digits. */
export function fileSize(bytes: number, locale: Locale): { key: MessageKey; value: string } {
  if (bytes < KILOBYTE)
    return { key: 'tasks.attachment.bytes', value: formatNumber(bytes, locale) };
  const megabytes = bytes / (KILOBYTE * KILOBYTE);
  if (megabytes < 1)
    return {
      key: 'tasks.attachment.kilobytes',
      value: formatNumber(Math.ceil(bytes / KILOBYTE), locale),
    };
  return {
    key: 'tasks.attachment.megabytes',
    value: formatNumber(Math.round(megabytes * 10) / 10, locale),
  };
}

/** API problem codes of the card's actions → message keys (others fall back by status). */
export const TASK_PROBLEMS: Readonly<Record<string, MessageKey>> = {
  DEPENDENCY_CYCLE: 'tasks.problem.cycle',
  VERSION_CONFLICT: 'tasks.problem.version',
  UNKNOWN_MENTION: 'tasks.problem.mention',
  VALIDATION_FAILED: 'tasks.problem.invalid',
  FILE_TOO_LARGE: 'knowledge.problem.tooLarge',
  FILE_EMPTY: 'knowledge.problem.empty',
  FILE_TYPE_NOT_ALLOWED: 'knowledge.problem.type',
  FILE_INFECTED: 'knowledge.problem.infected',
  FILE_NOT_SCANNED: 'tasks.problem.notScanned',
  STORAGE_NOT_CONFIGURED: 'knowledge.problem.storage',
};

/** Media types of the attachment kinds the API accepts (`Attachment.file_type`). */
const ATTACHMENT_TYPES = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  txt: 'text/plain',
  csv: 'text/csv',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
} as const;

export const ACCEPTED_ATTACHMENTS = acceptOf(ATTACHMENT_TYPES);
export const attachmentType = (fileName: string) => mediaTypeIn(ATTACHMENT_TYPES, fileName);
