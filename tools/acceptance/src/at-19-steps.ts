// The AT-19 steps (T-414), run in the API container against the real API and engines. `seed` writes
// what the backup must carry: people in the realm, a CRM lead (Corteza), a content draft whose
// review task waits in Flowable, an attachment in the object store. `after` writes a second lead
// once the base backup exists, so only the WAL archive holds it. `check` proves both in the
// restored stack: SSO sign-in, CRM reads (through the KEK-sealed Corteza secret), the restored
// settings, the file download and the workflow instance moving on.
import { createHash, randomBytes } from 'node:crypto';
import { apiAs, type Api } from './http.ts';
import { userToken } from './keycloak.ts';
import { cardOf, expectStatus, move } from './scenario.ts';
import type { Org, Person } from './seed.ts';

const API = 'http://127.0.0.1:3001/api/v1';
/** The backup folder (`ops.backup_target`) the source writes and the restore reads. */
export const TARGET = 'at19';
const REVIEW = 'بازبینی محتوا';
const APPROVAL = 'تأیید برند و حقوقی';

export type Role = 'admin' | 'seller' | 'writer' | 'reviewer' | 'approver';
export interface Seed {
  org: Org;
  people: Record<Role, Person>;
  leads: string[];
  draft: string;
  card: string;
  attachment: { id: string; sha256: string; size: number };
}

export const as = (person: Person) => apiAs(API, () => userToken(person.user));
const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

export async function createLead(api: Api, name: string) {
  const created = await api<{ id: string }>('POST', '/leads', {
    body: { source: 'manual', full_name: name, phone: '+989121114455' },
  });
  expectStatus(created, 201, 'POST /leads');
  return created.body.id;
}

/** A submitted draft and the review card its Flowable process put on the content board. */
export async function reviewTask(people: Record<Role, Person>, org: Org) {
  const writer = as(people.writer);
  const draft = await writer<{ id: string }>('POST', '/drafts', {
    body: {
      brand_id: org.brand,
      format: 'caption',
      title: 'اطلاعیهٔ بازیابی',
      blocks: [{ type: 'paragraph', dir: 'rtl', text: 'این پیش‌نویس پیش از پشتیبان‌گیری ثبت شد.' }],
    },
  });
  expectStatus(draft, 201, 'POST /drafts');
  const submitted = await writer('POST', `/drafts/${draft.body.id}/submit`, { ifMatch: '"1"' });
  expectStatus(submitted, 202, 'submit');
  const card = await cardOf(as(people.reviewer), org, draft.body.id, REVIEW);
  return { draft: draft.body.id, card: card.id };
}

export async function attach(api: Api, card: string) {
  const content = `AT-19 پیوست ${randomBytes(12).toString('hex')}\n`;
  const answer = await api<{ id: string }>(
    'POST',
    `/tasks/${card}/attachments?file_name=at19.txt`,
    {
      raw: content,
      contentType: 'text/plain',
    },
  );
  expectStatus(answer, 201, 'POST /tasks/:id/attachments');
  const bytes = Buffer.from(content);
  return { id: answer.body.id, sha256: sha256(bytes), size: bytes.length };
}

export async function signIn(seed: Seed) {
  const reviewer = seed.people.reviewer;
  const me = await as(reviewer)<{ id: string }>('GET', '/me');
  expectStatus(me, 200, 'GET /me');
  if (me.body.id !== reviewer.id) throw new Error(`/me is ${me.body.id}, not ${reviewer.id}`);
  return `${reviewer.user.username} signed in with the password set before the backup (Keycloak token, password grant); /me 200 = the same profile ${me.body.id}`;
}

export async function crmReads(seed: Seed) {
  const seller = as(seed.people.seller);
  const read = [];
  for (const id of seed.leads) {
    const lead = await seller<{ full_name: string }>('GET', `/leads/${id}`);
    expectStatus(lead, 200, `GET /leads/${id}`);
    read.push(`${id} «${lead.body.full_name}»`);
  }
  return `leads read from Corteza through the API (its client secret unsealed with the supplied KEK): ${read.join('; ')}`;
}

interface SystemView {
  backup: {
    enabled: boolean;
    target: string;
    kinds: { kind: string; last_success_at: string | null }[];
  };
}

export async function settings(seed: Seed) {
  const system = await as(seed.people.admin)<SystemView>('GET', '/admin/system');
  expectStatus(system, 200, 'GET /admin/system');
  const { backup } = system.body;
  const successes = backup.kinds.map((kind) => `${kind.kind} ${kind.last_success_at}`);
  if (
    !backup.enabled ||
    backup.target !== TARGET ||
    backup.kinds.some((kind) => !kind.last_success_at)
  )
    throw new Error(`backup settings: ${JSON.stringify(backup)}`);
  return `/admin/system: backups enabled, target «${backup.target}», last success ${successes.join(', ')}`;
}

export async function download(seed: Seed) {
  const path = `/tasks/${seed.card}/attachments/${seed.attachment.id}/url`;
  const link = await as(seed.people.reviewer)<{ url: string }>('GET', path);
  expectStatus(link, 200, `GET ${path}`);
  const response = await fetch(link.body.url, { signal: AbortSignal.timeout(60_000) });
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!response.ok || sha256(bytes) !== seed.attachment.sha256)
    throw new Error(`download ${response.status}: ${bytes.length} bytes, sha-256 differs`);
  return `attachment ${seed.attachment.id}: presigned URL 200, ${bytes.length} bytes, sha-256 equal to the uploaded file`;
}

export async function workflowMovesOn(seed: Seed) {
  const reviewer = as(seed.people.reviewer);
  const review = await cardOf(reviewer, seed.org, seed.draft, REVIEW);
  expectStatus(await move(reviewer, seed.org, review, 'reviewed'), 200, 'review → reviewed');
  const approval = await cardOf(as(seed.people.approver), seed.org, seed.draft, APPROVAL);
  return `review card ${review.id} (started before the backup) → reviewed 200 → Flowable went on to «${APPROVAL}» (${approval.id})`;
}
