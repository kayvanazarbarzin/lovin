// Server-side data of a draft's publication section (T-572): its publications and reviews (draft
// viewers), and — only for publishers, so a viewer's page view audits no denied call — the channel
// accounts a target may use and the files people attached to each manual publish card.
import type { Session } from '../../lib/auth/store.ts';
import { apiFetch } from '../../lib/session.ts';
import {
  needsEvidence,
  type CardFile,
  type Publication,
  type PublishAccount,
  type Review,
} from './publication-model.ts';

export interface PublicationData {
  publications: Publication[];
  reviews: Review[];
  accounts: PublishAccount[];
  /** Manual card id → its files. */
  cardFiles: Record<string, CardFile[]>;
}

async function json<T>(session: Session, path: string, fallback: T): Promise<T> {
  const response = await apiFetch(session, path);
  return response.ok ? ((await response.json()) as T) : fallback;
}

async function cardFiles(session: Session, publications: Publication[]) {
  const cards = publications.filter(needsEvidence).flatMap((item) => item.task_id ?? []);
  const entries = await Promise.all(
    [...new Set(cards)].map(async (taskId) => {
      const task = await json(session, `/tasks/${taskId}`, { attachments: [] as CardFile[] });
      return [taskId, task.attachments] as const;
    }),
  );
  return Object.fromEntries(entries);
}

export async function loadPublications(
  session: Session,
  draftId: string,
  permissions: Record<string, unknown>,
): Promise<PublicationData> {
  const publisher = Boolean(permissions['content.draft.publish']);
  const [list, reviews, accounts] = await Promise.all([
    json(session, `/drafts/${draftId}/publications`, { items: [] as Publication[] }),
    json(session, `/drafts/${draftId}/reviews`, { items: [] as Review[] }),
    publisher && permissions['channels.account.view']
      ? json(session, '/channels/accounts', [] as PublishAccount[])
      : [],
  ]);
  const files =
    publisher && permissions['tasks.task.view'] ? await cardFiles(session, list.items) : {};
  return {
    publications: list.items,
    reviews: reviews.items,
    accounts: Array.isArray(accounts) ? accounts : [],
    cardFiles: files,
  };
}
