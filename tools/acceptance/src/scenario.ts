// The AT-12 steps (T-333), run inside the offline stack against the real API, worker and engines:
// CRM edits in Corteza, a content draft through review and approval (Flowable), a local-model turn
// (Ollama via the AI gateway), and a Bale reply that must end `failed` with a reason, never `sent`.
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { waitFor, type Answer, type Api } from './http.ts';
import type { Org } from './seed.ts';

export interface Step {
  name: string;
  ok: boolean;
  detail: string;
}

export async function step(name: string, check: () => Promise<string>): Promise<Step> {
  try {
    return { name, ok: true, detail: await check() };
  } catch (error) {
    return { name, ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

export function expectStatus(answer: Answer, status: number, what: string) {
  if (answer.status === status) return;
  throw new Error(`${what}: ${answer.status} ${JSON.stringify(answer.body).slice(0, 300)}`);
}

export async function crmEdits(api: Api) {
  const created = await api<{ id: string }>('POST', '/leads', {
    body: { source: 'manual', full_name: 'مشتری آفلاین', phone: '+989121112233' },
  });
  expectStatus(created, 201, 'POST /leads');
  const id = created.body.id;
  const edited = await api('PATCH', `/leads/${id}`, {
    body: { status: 'contacted', full_name: 'مشتری آفلاین (ویرایش شد)' },
    ifMatch: created.etag ?? '',
    contentType: 'application/merge-patch+json',
  });
  expectStatus(edited, 200, 'PATCH /leads/:id');
  const read = await api<{ status: string; full_name: string }>('GET', `/leads/${id}`);
  expectStatus(read, 200, 'GET /leads/:id');
  if (read.body.status !== 'contacted') throw new Error(`lead status is ${read.body.status}`);
  return `lead ${id} created (201, ETag ${created.etag}) and edited (200, ETag ${edited.etag}); read back from Corteza: status contacted, name «${read.body.full_name}»`;
}

export interface Card {
  id: string;
  title: string;
  version: number;
  column_id: string;
  related?: { id: string } | null;
}

export function cardOf(api: Api, org: Org, draftId: string, title: string) {
  return waitFor(
    `card «${title}»`,
    async () => {
      const board = await api<{ columns?: { tasks: Card[] }[] }>(
        'GET',
        `/tasks/boards/${org.board.id}`,
      );
      return (board.body.columns ?? [])
        .flatMap((column) => column.tasks)
        .find(
          (task) =>
            task.related?.id === draftId &&
            task.title === title &&
            task.column_id === org.board.columns['awaiting'],
        );
    },
    180,
  );
}

export const move = (api: Api, org: Org, card: Card, column: string) =>
  api('POST', `/tasks/${card.id}/transition`, {
    body: { target_column_id: org.board.columns[column], expected_version: card.version },
  });

/** Approval waits for the worker's brand check (local model) — `brandguard_pending` until then. */
function approve(api: Api, org: Org, card: Card) {
  return waitFor(
    'approval after the brand check',
    async () => {
      const answer = await move(api, org, card, 'approved');
      if (answer.status === 200) return answer;
      const detail = (answer.body as { detail?: string } | null)?.detail;
      if (answer.status === 409 && detail === 'brandguard_pending') return undefined;
      expectStatus(answer, 200, 'approval card → approved');
      return undefined;
    },
    600,
  );
}

export interface ContentPeople {
  writer: Api;
  reviewer: Api;
  approver: Api;
}

export async function contentApproval(people: ContentPeople, org: Org) {
  const draft = await people.writer<{ id: string }>('POST', '/drafts', {
    body: {
      brand_id: org.brand,
      format: 'caption',
      title: 'اطلاعیهٔ ساعت کاری',
      blocks: [
        { type: 'paragraph', dir: 'rtl', text: 'فروشگاه روزهای تعطیل از ۱۰ تا ۱۸ باز است.' },
      ],
    },
  });
  expectStatus(draft, 201, 'POST /drafts');
  const id = draft.body.id;
  expectStatus(
    await people.writer('POST', `/drafts/${id}/submit`, { ifMatch: '"1"' }),
    202,
    'submit',
  );
  const review = await cardOf(people.reviewer, org, id, 'بازبینی محتوا');
  expectStatus(await move(people.reviewer, org, review, 'reviewed'), 200, 'review → reviewed');
  const approval = await cardOf(people.approver, org, id, 'تأیید برند و حقوقی');
  await approve(people.approver, org, approval);
  const next = await cardOf(people.reviewer, org, id, 'زمان‌بندی انتشار');
  return `draft ${id}: submit 202 → BPM card «بازبینی محتوا» → reviewed 200 → «تأیید برند و حقوقی» (after the worker's brand check) → approved 200 → next BPM task «زمان‌بندی انتشار» (${next.id})`;
}

export async function localModel(api: Api) {
  const answer = await api<{ kind: string; text?: string }>('POST', '/ai/agent', {
    body: { message: 'یک جملهٔ کوتاه برای خوشامدگویی به مشتری فروشگاه بنویس.' },
  });
  expectStatus(answer, 200, 'POST /ai/agent');
  const text = answer.body.kind === 'reply' ? (answer.body.text ?? '').trim() : '';
  if (!text) throw new Error(`model turn: ${JSON.stringify(answer.body).slice(0, 300)}`);
  return `local model replied (${text.length} chars): «${text.slice(0, 90)}»`;
}

type Receipt = { status: string; error: string | null };
/** The provider's circuit breaker opens after this many failed sends (T-212 default). */
const BREAKER_THRESHOLD = 5;

/** The receipts once the breaker has opened; from then on the send is deferred (never dead-lettered)
 * and goes out when the provider answers again. */
async function breakerOpened(pool: pg.Pool, messageId: string) {
  const { rows } = await pool.query<Receipt>(
    'SELECT status, error FROM chnl.delivery_receipt WHERE message_id = $1 ORDER BY id',
    [messageId],
  );
  const failed = rows.filter((row) => row.status === 'failed').length;
  return failed >= BREAKER_THRESHOLD ? rows : undefined;
}

export async function baleReplyFails(api: Api, pool: pg.Pool, conversation: string) {
  const text = `پاسخ آزمون آفلاین ${randomUUID().slice(0, 8)}`;
  const path = `/inbox/conversations/${conversation}/messages`;
  const sent = await api('POST', path, { body: { text, client_msg_id: randomUUID() } });
  expectStatus(sent, 202, 'reply');
  type Item = { id: string; body: string | null; direction: string; delivery: string | null };
  const thread = async () => (await api<{ items: Item[] }>('GET', path)).body.items;
  const message = (await thread()).find((item) => item.direction === 'out' && item.body === text);
  if (!message) throw new Error('the reply is not in the thread');
  const rows = await waitFor('failed Bale sends', () => breakerOpened(pool, message.id), 300);
  if (rows.some((row) => !['queued', 'failed'].includes(row.status)))
    throw new Error(`receipts: ${JSON.stringify(rows)}`);
  const failures = rows.filter((row) => row.status === 'failed');
  if (failures.some((row) => !row.error)) throw new Error('a failure without reason');
  const shown = (await thread()).find((item) => item.id === message.id)?.delivery;
  if (shown !== 'failed') throw new Error(`thread shows delivery ${shown}`);
  return `reply ${message.id}: 202 → receipts ${rows.map((row) => row.status).join(', ')} (reason «${failures.at(-1)?.error}»), never sent; breaker open, later retries deferred; thread shows delivery «failed»`;
}
